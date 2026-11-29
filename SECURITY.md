# Política de segurança

O Van Bijoux Sys é um app desktop usado por uma única pessoa. O banco SQLite vive
só na máquina dela e nenhum dado do negócio sai de lá. A única comunicação de rede
é a checagem de atualização no GitHub Releases.

Por isso a prioridade deste documento é a **integridade do banco**: perder ou
corromper estoque, vendas e caixa é o pior cenário, e pesa mais que sigilo.

## Versões suportadas

Só a última release publicada em
[GitHub Releases](https://github.com/JulianoMRA/VanBijouxSys/releases). O
auto-update leva a correção até quem usa; versões anteriores não recebem patch.

## Reportar uma vulnerabilidade

**Não abra issue pública.** Reporte por
[GitHub Security Advisories privado](https://github.com/JulianoMRA/VanBijouxSys/security/advisories/new),
com:

- descrição do problema e passos para reproduzir;
- impacto estimado;
- versão afetada (nome do instalador ou a versão exibida no app).

Projeto pessoal, sem SLA formal. Segurança é tratada antes de funcionalidade.

## Modelo de ameaças

### Atualização automática

É o caminho mais curto entre o repositório e a máquina da usuária, e não passa por
conferência humana dela.

- O `electron-updater` baixa o instalador da release marcada como latest e confere
  o sha512 declarado no `latest.yml`. Como os dois vêm da mesma release, isso
  protege contra download corrompido, não contra release maliciosa.
- **O instalador não é assinado.** Sem `publisherName`, o `electron-updater` não
  verifica assinatura: quem conseguir publicar uma release no repositório entrega
  código à máquina dela. A proteção real é a conta do GitHub que publica.
- Antes de o instalador ser aplicado, o app faz backup do banco
  (`update-downloaded` em `src/main/updater.ts`), porque a versão nova pode migrar
  o schema. É uma cópia por versão, numa cota separada da dos backups diários.
- A instalação só começa quando a usuária confirma, com o app aberto, e roda com a
  janela do instalador visível; ao terminar, o app reabre sozinho
  (`src/main/servicos/atualizacao.ts`). Até a 1.15 o instalador rodava em silêncio
  ao fechar o app, e em setembro de 2026 três instalações morreram no meio porque o
  notebook suspendeu logo depois — numa delas o app ficou desinstalado. Antes de
  chamar o instalador o app grava `atualizacao-em-andamento.json`, e o boot
  seguinte registra no log se a instalação terminou.

### Janela, renderer e preload

- `sandbox: true`; `contextIsolation` e `nodeIntegration` nos padrões do Electron
  (ligado e desligado).
- CSP estrita (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`)
  injetada como meta tag no HTML de produção pelo plugin `csp-producao` do
  `electron.vite.config.ts`. Em `npm run dev` não há CSP, porque o HMR do Vite
  precisa de script inline.
- Navegação só é aceita para o mesmo documento que a janela já carrega; só o
  fragmento pode mudar, que é como o `HashRouter` troca de tela
  (`src/main/navegacao.ts`). A comparação é por protocolo, host e caminho, **nunca
  por origem** (a de toda URL `file:` é `'null'`) **nem por prefixo**. Janela sem
  página recusa tudo.
- O preload expõe só o `window.api`, com uma função por canal IPC do app. Não há
  `ipcRenderer` genérico nem `process` ao alcance do renderer.
- Os canais só respondem ao documento do app, no frame principal da janela
  (`src/main/ipc/remetente.ts`). O preload roda em qualquer página que carregue na
  janela: se uma navegação escapasse da guarda, a página estranha teria o
  `window.api` inteiro, e as chamadas dela são recusadas e registradas no log. O
  documento do app é o primeiro que a janela carrega, na forma em que o Chromium o
  registra, para acento ou espaço no caminho da instalação não recusarem o próprio
  app.
- Toda permissão do navegador (câmera, microfone, notificação, localização, área de
  transferência e as demais) é negada (`src/main/permissoes.ts`). O app não usa
  nenhuma, e o Electron concede todas quando ninguém responde.
- `window.open` é sempre negado. Só URL `http:` ou `https:` segue para o navegador
  do sistema; `javascript:`, `file:`, `data:` e handlers de protocolo do Windows
  são recusados e registrados no log.

### Processo principal e binário

- Instância única (`requestSingleInstanceLock`). Não é só conforto: restaurar um
  backup sobrescreve o `.db` e apaga o WAL, o que corromperia o que outra instância
  aberta ainda estivesse escrevendo.
- Fuses do Electron no binário empacotado: `runAsNode`, `NODE_OPTIONS` e argumentos
  de inspect desligados; o app só carrega de dentro do `app.asar`, e só se o hash do
  cabeçalho dele bater com o gravado no executável (`enableEmbeddedAsarIntegrityValidation`).
  A instalação é por usuário, numa pasta que qualquer programa da conta dela
  escreve: sem a integridade, trocar o `app.asar` bastaria para rodar código com
  acesso ao banco.
- O `app.asar` leva só `out/`, o `package.json` e as dependências do processo
  principal (`files` no `build` do `package.json`). O que o renderer usa (React,
  React Router, Recharts, lucide, fontes) vai inteiro no bundle do Vite e é
  dependência de desenvolvimento; source maps e o código-fonte C do
  `better-sqlite3` ficam de fora. Arquivo local do repositório, como `.claude/` ou
  um `.env`, não entra no instalador público — até a 1.11.0 entrava, e as releases
  antigas no GitHub levam o `.claude/settings.local.json` da época (só regras de
  permissão e um caminho local, sem segredo).
- Falha de boot ou exceção síncrona não capturada grava no log, avisa, fecha o
  banco e encerra o app com código 1 (`src/main/encerramento.ts`). Rejeição de
  promise sem tratamento só vai para o log.

### Banco, backup e restauração

- Backup pela API de backup online do SQLite, consistente com o WAL ativo; nunca
  por cópia de arquivo com o banco aberto.
- Backup antes de migrar o schema, backup diário com 10 dias de histórico e backup
  do estado atual antes de restaurar outro. Diários e extras têm cotas separadas
  (RN-15), e o arquivo escolhido para restaurar é copiado antes que a rotação
  possa apagá-lo. A troca do banco é um rename atômico, e uma falha com o banco já
  fechado reinicia o app com os dados que estavam em uso.
- Os caminhos de exportar e restaurar são escolhidos em diálogo nativo aberto pelo
  processo principal. O renderer não envia caminho nenhum.
- Antes de restaurar, o arquivo passa por `integrity_check`, precisa ter as tabelas
  do app e não pode vir de uma versão mais nova que a instalada; a usuária confirma
  num segundo diálogo.
- Valor que vai para o SQL passa sempre por parâmetro, pelo Drizzle ou por `prepare`
  com `?`. O que se concatena são trechos fixos do código: nomes de tabela nas
  migrações e filtros de data do painel, montados com placeholders.
- Banco migrado por uma versão mais nova do app é recusado no boot, antes de
  qualquer escrita (`BancoMaisNovoQueOApp` em `src/main/database/migrations.ts`).
  Em setembro de 2026 um instalador antigo (1.7.1) rodou por cima da versão atual
  na máquina da cliente e abriu um banco que já não era dele.

### Exportação

A lista de insumos sai em CSV para a usuária abrir no Excel. O nome do insumo, o
único texto livre da planilha, vai entre aspas, com as aspas internas dobradas, e
ganha um apóstrofo na frente quando começa com `=`, `+`, `-`, `@`, tab ou CR: sem
isso, um nome como `=HYPERLINK(...)` viraria fórmula ao abrir a planilha
(`src/renderer/src/utils/csv-de-insumos.ts`). O caminho do arquivo é escolhido
em diálogo nativo aberto pelo processo principal.

### Log

`<userData>/logs/main.log` recebe falhas de handler, de backup, de migração e de
boot, com stack, e os erros da tela: o que o `ErrorBoundary` pega e as exceções e
promessas sem tratamento do renderer chegam pelo canal `app:registrarErroDaTela`,
com tamanho limitado. Fica só na máquina e não é enviado a lugar nenhum.

## Lacunas conhecidas

Registradas para não ficarem silenciosas:

- **Instalador sem assinatura.** Quem publicar uma release no repositório entrega
  código à máquina da usuária pelo auto-update (ver Atualização automática); a
  proteção é a conta do GitHub que publica. Assinar também tiraria o alerta do
  SmartScreen.

Os canais IPC, que já constaram aqui, validam o payload com zod desde a 1.14: os 48
passam por `registrarCanal` (`src/main/ipc/canal.ts`).

## Dependências

O pipeline roda `npm audit --omit=dev --audit-level=high`. Ele reporta a árvore de
produção, mas **não mostra o Electron**, que é dependência de desenvolvimento e ao
mesmo tempo o runtime que vai inteiro no instalador (Chromium, Node, `contextBridge`).
Alerta do pacote `electron` chega à máquina da usuária: conferir com `npm audit`
completo, manter o Electron no patch mais recente da major em uso e trocar de major
antes do fim do suporte dela ([calendário](https://releases.electronjs.org/schedule)):
cada major recebe correções por cerca de seis meses.

O mesmo vale para os pacotes do renderer: desde que viraram dependências de
desenvolvimento, o audit de produção não os mostra, mas o código deles chega à
máquina dela dentro do bundle. Os advisories aceitos do `react-router`, abaixo, só
aparecem no `npm audit` completo.

Em 2026-09-14 o Electron foi de 41.0.4 para 41.10.7 (19 advisories da linha 41, três
high), e o audit de produção foi de 6 alertas para 2. A linha 41 perdeu o suporte em
2026-08-25, e a 41.10.7 foi a última dela. Em 2026-09-23 o app foi para a 44.4.5
(Chromium 152), com suporte até 2027-03-02; a próxima troca de major precisa sair
antes disso.

Em 2026-11-29 o `zod` foi de 4.6.5 para 4.6.7 por causa do GHSA-mrhx-c7xc-m3w5
(high): um array grande o bastante, validado elemento por elemento, esgota a memória.
A correção só para antes do parse quando o array tem tamanho máximo (`.max()` ou
tamanho fixo), e os arrays dos canais não têm (receita da variação, itens da venda,
custos da feira). O risco segue baixo porque só o documento do app chama os canais
(`soDoDocumentoDoApp`); pôr um máximo neles é o que faria a correção valer aqui. A
4.6.7 tem o mesmo código da 4.6.6: a versão saiu de novo depois que o repositório do
`zod` teve commits maliciosos revertidos, que segundo os mantenedores nunca foram
publicados no npm. O pacote foi conferido antes da troca: sem script de instalação,
sem dependência, e a diferença para a 4.6.5 só no parse de array, `Set` e `Map` e nos
tipos de record.

### Advisories aceitos

Os dois do `react-router` 6.30.6, corrigidos só na 7.18. Revisar a cada release; a
migração para a 7 fica para depois dos testes de tela.

- **GHSA-wrjc-x8rr-h8h6** (moderate), open redirect por barra invertida em `<Link>` e
  `useNavigate`. Exige um caminho de navegação vindo de fora; as rotas do app são
  constantes no código, e a janela recusa navegar para outro documento.
- **GHSA-337j-9hxr-rhxg** (moderate), injeção de construtor em `deserializeErrors()`
  na hidratação SSR. O app não tem SSR: o `HashRouter` roda só no cliente.

Se uma dessas premissas mudar, o advisory volta a valer.

### Só na cadeia de build

O `npm audit` completo ainda lista alertas em ferramentas que rodam só no build e não
vão para o instalador, a maioria na cadeia do `electron-builder` 26.8.1 (`tar`,
`@xmldom/xmldom`, `app-builder-lib`) e do Vite. Atualizar o `electron-builder` mexe
no instalador e no updater, e fica para um PR próprio, com teste de instalação e de
auto-update.

## Fora de escopo

- Acesso físico ou conta do Windows comprometida: o banco não é criptografado, e
  quem tem a conta da usuária tem os dados.
- Vulnerabilidade em dependência sem caminho explorável neste app.
