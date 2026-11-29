import Database from 'better-sqlite3'
import { app, dialog } from 'electron'
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} from 'fs'
import { dirname, join } from 'path'
import { registro } from '../registro'
import { closeDatabase, getDbPath, getSqlite } from './index'
import { versaoAlvo } from './migrations'
import {
  ehArquivoDeBackup,
  nomeDeBackup,
  selecionarParaRemover,
  temBackupAntesDaVersao,
  temBackupDoDia,
  type ArquivoBackup,
  type MotivoDoBackup
} from './backup-rules'

export function getBackupDir(): string {
  return join(app.getPath('userData'), 'backups')
}

function nomesDeBackup(): string[] {
  const dir = getBackupDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(ehArquivoDeBackup)
}

function listarBackups(): ArquivoBackup[] {
  const dir = getBackupDir()
  return nomesDeBackup().map((nome) => {
    const caminho = join(dir, nome)
    return { caminho, modificadoEm: statSync(caminho).mtimeMs }
  })
}

function rotacionar(): void {
  for (const antigo of selecionarParaRemover(listarBackups())) {
    rmSync(antigo.caminho, { force: true })
  }
}

/**
 * Grava uma cópia na pasta de backups pela API de backup do SQLite, que é
 * consistente mesmo com o WAL ativo e o app escrevendo — copiar o arquivo na mão
 * não seria. Sem motivo é a cópia do dia; com motivo, a de antes de atualizar,
 * migrar ou restaurar, que tem cota própria na rotação (RN-15).
 */
export async function criarBackup(motivo?: MotivoDoBackup): Promise<string> {
  const caminho = join(getBackupDir(), nomeDeBackup(new Date(), motivo))
  mkdirSync(dirname(caminho), { recursive: true })
  await getSqlite().backup(caminho)
  rotacionar()
  return caminho
}

/** Cópia no caminho que a usuária escolheu, fora da pasta de backups e da rotação. */
export async function exportarBackup(destino: string): Promise<string> {
  mkdirSync(dirname(destino), { recursive: true })
  await getSqlite().backup(destino)
  return destino
}

/** RN-15: um backup por dia de uso; devolve o caminho, ou null se o do dia já existia. */
export async function backupDiario(): Promise<string | null> {
  if (temBackupDoDia(nomesDeBackup(), new Date())) return null
  return criarBackup()
}

const versoesEmBackup = new Set<string>()

/**
 * RN-15: uma cópia por versão baixada. O electron-updater avisa de novo a cada
 * checagem que encontra a atualização já baixada — no boot e a cada clique em
 * "Verificar atualizações" —, e dois avisos podem chegar quase juntos. Devolve
 * null quando a cópia daquela versão já existe.
 */
export async function backupAntesDaAtualizacao(versao: string): Promise<string | null> {
  if (versoesEmBackup.has(versao) || temBackupAntesDaVersao(nomesDeBackup(), versao)) return null
  versoesEmBackup.add(versao)
  try {
    return await criarBackup({ tipo: 'atualizacao', versao })
  } finally {
    versoesEmBackup.delete(versao)
  }
}

export function validarBackup(caminho: string): { ok: true } | { ok: false; erro: string } {
  let teste: InstanceType<typeof Database> | null = null
  try {
    teste = new Database(caminho, { readonly: true, fileMustExist: true })
    if (teste.pragma('integrity_check', { simple: true }) !== 'ok') {
      return { ok: false, erro: 'O arquivo está corrompido e não pode ser restaurado.' }
    }
    const tabelas = teste
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name IN ('sales', 'products', 'product_variations')`
      )
      .all()
    if (tabelas.length < 3) {
      return { ok: false, erro: 'O arquivo não é um backup do Van Bijoux Sys.' }
    }
    // Restaurado, o banco de uma versão mais nova faria o boot recusar o próprio banco
    // (BancoMaisNovoQueOApp), e o app não abriria mais até alguém instalar a versão nova.
    // Backup de versão anterior passa: o boot aplica as migrações que faltam.
    if ((teste.pragma('user_version', { simple: true }) as number) > versaoAlvo()) {
      return {
        ok: false,
        erro:
          'Este backup foi feito por uma versão mais nova do Van Bijoux Sys. ' +
          'Atualize o aplicativo em "Verificar atualizações" e tente restaurar de novo.'
      }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, erro: err instanceof Error ? err.message : String(err) }
  } finally {
    teste?.close()
  }
}

/** Força o conteúdo do arquivo para o disco antes de ele virar o banco. */
function gravarNoDisco(caminho: string): void {
  const arquivo = openSync(caminho, 'r+')
  try {
    fsyncSync(arquivo)
  } finally {
    closeSync(arquivo)
  }
}

/**
 * Troca o arquivo do banco, já fechado, pela cópia da origem. O WAL do banco antigo
 * sai antes: aplicado sobre o restaurado, corromperia os dois. A troca é um rename na
 * mesma pasta, que o sistema faz de uma vez — copiar por cima deixava o banco pela
 * metade se o computador desligasse no meio.
 */
function trocarOBanco(copiaDaOrigem: string, destino: string): void {
  for (const sufixo of ['-wal', '-shm']) {
    rmSync(`${destino}${sufixo}`, { force: true })
  }
  renameSync(copiaDaOrigem, destino)
}

/**
 * Substitui o banco em uso. Antes de sobrescrever, guarda o estado atual num
 * backup próprio — restaurar o arquivo errado não pode ser um caminho sem volta.
 * O app reinicia porque a conexão e todos os prepared statements morrem aqui.
 *
 * A origem é copiada antes de tudo: ela costuma estar na própria pasta de backups,
 * e o backup de segurança roda a rotação. Sem a cópia, restaurar o backup mais
 * antigo de uma pasta cheia apagava o arquivo escolhido com o banco já fechado.
 *
 * Depois de fechar o banco, o app reinicia de qualquer jeito. Se a troca falhar
 * (arquivo preso por outro programa, disco cheio), ela vê o aviso e o app volta com
 * os dados que estavam em uso; parar no erro deixava a janela aberta sem banco, e
 * toda tela falhava até ela fechar o app.
 */
export async function restaurarBackup(origem: string): Promise<void> {
  const destino = getDbPath()
  const copiaDaOrigem = `${destino}.restaurando`

  try {
    copyFileSync(origem, copiaDaOrigem)
    gravarNoDisco(copiaDaOrigem)
    await criarBackup({ tipo: 'restauracao' })
  } catch (erro) {
    rmSync(copiaDaOrigem, { force: true })
    throw erro
  }

  try {
    closeDatabase()
    trocarOBanco(copiaDaOrigem, destino)
  } catch (erro) {
    rmSync(copiaDaOrigem, { force: true })
    registro.error('[backup] a restauração falhou com o banco fechado; o app reinicia:', erro)
    dialog.showErrorBox(
      'Não foi possível restaurar o backup',
      'Os dados que estavam em uso não foram alterados, e o aplicativo vai reiniciar com eles. ' +
        'Os detalhes ficaram registrados no log.'
    )
  }

  app.relaunch()
  app.exit(0)
}
