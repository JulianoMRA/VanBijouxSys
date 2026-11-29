import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * RN-15. A segunda porta da restauração, com o better-sqlite3 de verdade sobre arquivos
 * numa pasta temporária: desde a 13 ele usa N-API e carrega no Node do vitest. Só o
 * Electron é trocado.
 */
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), relaunch: vi.fn(), exit: vi.fn() },
  dialog: { showErrorBox: vi.fn() }
}))

import { validarBackup } from '../../main/database/backup'
import { MIGRACOES, versaoAlvo } from '../../main/database/migrations'

let pasta: string

beforeEach(() => {
  pasta = mkdtempSync(join(tmpdir(), 'vanbijoux-validacao-'))
})

afterEach(() => {
  rmSync(pasta, { recursive: true, force: true })
})

/** Banco do app gravado em arquivo, com as migrações que a versão pedida conhece. */
function backupNaVersao(versao: number): string {
  const caminho = join(pasta, `backup-${versao}.db`)
  const banco = new Database(caminho)
  try {
    for (const migracao of MIGRACOES.filter((m) => m.versao <= versao)) migracao.aplicar(banco)
    banco.pragma(`user_version = ${versao}`)
  } finally {
    banco.close()
  }
  return caminho
}

describe('validarBackup: versão do banco', () => {
  it('should_accept_a_backup_made_by_this_version', () => {
    expect(validarBackup(backupNaVersao(versaoAlvo()))).toEqual({ ok: true })
  })

  it('should_accept_a_backup_from_an_older_version_because_the_boot_migrates_it', () => {
    expect(validarBackup(backupNaVersao(1))).toEqual({ ok: true })
  })

  it('should_refuse_a_backup_made_by_a_newer_version', () => {
    // Restaurado, ele faria o app reiniciar e recusar o próprio banco no boot: o app não
    // abriria mais até alguém instalar a versão nova.
    const resultado = validarBackup(backupNaVersao(versaoAlvo() + 1))

    expect(resultado).toEqual({ ok: false, erro: expect.stringMatching(/versão mais nova/) })
  })
})

describe('validarBackup: arquivo de outro programa', () => {
  it('should_refuse_a_database_without_the_app_tables', () => {
    const caminho = join(pasta, 'outro.db')
    const banco = new Database(caminho)
    banco.exec('CREATE TABLE contatos (id INTEGER PRIMARY KEY, nome TEXT)')
    banco.close()

    expect(validarBackup(caminho)).toEqual({
      ok: false,
      erro: 'O arquivo não é um backup do Van Bijoux Sys.'
    })
  })
})
