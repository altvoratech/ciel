# Testes do Ciel

O caminho mais curto para testar uma conversa completa é `npm run test:integration`.
Ele compila os binários Go e Rust, abre a CLI TypeScript e usa um modelo simulado
em `127.0.0.1`. As ferramentas leem e escrevem arquivos reais em um diretório
temporário. O teste cria suas próprias credenciais e não consome tokens.

## Preparar o checkout

Execute os comandos na raiz. Use Go, Node.js, npm e Rust nas [versões fixadas](#versões-fixadas),
Git e um shell POSIX. As gramáticas do mapa exigem CGO e compilador C.
O visualizador Bash e o executor usam Rust e Cargo, instalados pelo `rustup`.
Para comparar as buscas, disponibilize `rg` e `fd` (ou `fdfind`) no `PATH`.

```sh
npm ci --ignore-scripts
npm run build
npm run verify:cli
./test.sh
```

`./test.sh` requer o nome `fd` no PATH. A web é opcional: em separado, rode
`npm --prefix web ci --ignore-scripts` e `npm run test:web`. Com ambos os ambientes
preparados, `npm run verify` reúne `verify:cli` e `test:web`.

O [executor de tarefas](../scripts/tasks.mjs) define a ordem e os pré-requisitos de
cada comando. Ele aceita várias tarefas e não repete o que elas têm em comum:
`node scripts/tasks.mjs test:go test:rust`. Resultados com data neste guia citam os
comandos `make` da época, [substituídos em 23/12/2026](decisoes/011-tarefas-em-node.md).

### Versões fixadas

`npm run build:native` e os testes só rodam com as versões exatas do projeto:

| Ferramenta | Arquivo | Se a sua versão for outra |
| --- | --- | --- |
| Go | [`go/go.mod`](../go/go.mod) | O `go` baixa a versão fixada. |
| Rust | [`rust-toolchain.toml`](../rust/rust-toolchain.toml) | O `rustup` baixa a versão fixada. |
| Node.js e npm | `devEngines` em [`package.json`](../package.json) | O npm para com `EBADDEVENGINES` e mostra a versão em `required`. Instale-a com `nvm install <versão>`. |
| Módulos npm | `package-lock.json` | A compilação para: rode `npm ci --ignore-scripts`. |

[`npm run toolchain`](../scripts/toolchain.mjs) faz só essa verificação, sem rede e
em cerca de 0,1 segundo. Para usar o Ciel já compilado, basta Node.js 22.19+.
[Por que a versão é exata](decisoes/010-versoes-fixadas.md).

O [`mise`](https://mise.jdx.dev) é opcional e instala Go, Rust e Node de uma vez:
`mise install` lê [`mise.toml`](../mise.toml). Com `nvm` e `rustup` nas mesmas
versões, ele não é necessário. Um `mise.toml` diferente dos arquivos acima
também bloqueia a compilação.

As versões fixadas vencem em 30 dias. `npm run toolchain:review` consulta as listas
oficiais de Go, Node e Rust e renova a data só se nenhuma versão estiver
atrasada, gravando-a em `scripts/toolchain-review.json`. Na última semana, o push
mostra um aviso. Vencido o prazo, o push e o CI param; compilar e testar na sua máquina
continua funcionando, inclusive sem rede. Para atualizar, mude o número no
arquivo da tabela e no `mise.toml`, instale a versão e rode a revisão de novo.
Inclua `scripts/toolchain-review.json` no commit: o push e o CI leem a data dali.

O `nvm` mantém as ferramentas npm globais por versão do Node. Ao instalar uma
versão nova, use `nvm install <nova> --reinstall-packages-from=<antiga>`. Se ela
já estiver instalada, execute `nvm use <nova>` e depois `nvm reinstall-packages <antiga>`.

[`npm audit`](../scripts/npm-audit.mjs) bloqueia vulnerabilidades de nível moderado
ou maior. Uma exceção aceita precisa de motivo e data de validade.

Cada linguagem trava as dependências no próprio lockfile:

| Linguagem | Lockfile | Trava |
| --- | --- | --- |
| Go | `go/go.sum` | `go -C go mod verify` e `go -C go mod tidy -diff` |
| Rust | [Lock único do workspace](../rust/Cargo.lock) | `--locked` nos builds e testes dos dois crates |
| Node.js | `package-lock.json` e [`install-lock/`](../packages/coding-agent/install-lock/package-lock.json) | `npm ci --ignore-scripts`; `npm run toolchain` confere o primeiro e `npm run check`, o segundo |
| Bun, só em outros projetos | `bun.lock` | `bun install --frozen-lockfile` |

O [`.npmrc`](../.npmrc) usa `engine-strict`: o npm recusa um pacote que não aceita o Node instalado.

### Bloqueio no CI

No [CI](../.github/workflows/ci.yml), a compilação final só começa depois que tudo passou:

| Job | O que roda |
| --- | --- |
| `prepare` | `npm run toolchain`, prazo das versões e download do catálogo que os outros jobs usam |
| `static` | `npm run lint`; código fora do formato também reprova |
| `unit` | `node scripts/tasks.mjs test:race test:rust` e `./test.sh` |
| `integration` | Leitores Go, `node scripts/tasks.mjs test:contract test:integration test:dev` e conformidade MCP |
| `security` e `audit` | [Segredos, vulnerabilidades, links e documentação](../.github/workflows/checks.yml) e [`npm audit`](../.github/workflows/npm-audit.yml) |
| `build` | `npm run build:offline`, só se os seis anteriores passaram |
| `gate` | Falha se qualquer job falhou, foi cancelado ou pulado |

Os testes compilam seus próprios binários, porque precisam deles para rodar. O
`gate` resume o resultado: o GitHub trata um job pulado como aprovado, e é isso
que acontece com o `build` quando um teste falha.

### Web pausada

A web está pausada e fora do CI. Hoje `npm run test:web` falha: enquanto uma
aprovação está pendente, `/history` espera o fim do turno, porque
[o servidor](../go/internal/server/web.go) usa a mesma trava para os dois, e a
consulta passa do limite de 20 segundos.

A primeira instalação, a obtenção dos catálogos e a compilação do daemon podem
precisar de rede. Após mudar TypeScript, rode `npm run build:ts` para
atualizar `dist/` com os dados locais. `npm run build:native` compila os binários Go,
o visualizador Bash e o daemon em Rust.
`./scripts/ciel-dev.sh` roda `npm run build:native` antes de abrir: testa o
código Go e Rust atual junto com o TypeScript, sem bundle. Teste a lógica de
cada linguagem com `go -C go test ./internal/<pacote>` e `cargo test --manifest-path rust/Cargo.toml --locked`; o lançador
dev cobre a integração; `npm run build:offline` e o smoke cobrem o bundle.

### Hooks do Git

`npm run build`, `build:offline` e `build:native` ativam os
hooks de [`.husky/`](../.husky/) no checkout principal, se `core.hooksPath` ainda
não estiver definido. Para conferir, rode `git config core.hooksPath`: a resposta
deve ser `.husky`.

| Momento | O que roda | Bloqueia quando |
| --- | --- | --- |
| `pre-commit` | lockfile, `ciel-docguard pre-commit`, `npm run check` | Uma verificação falha |
| `commit-msg` | `ciel-docguard commit-msg` | O código mudou sem o documento correspondente |
| `pre-push` | `ciel-docguard pre-push`, `npm run verify:push`: prazo das versões, `check:go`, `check`, `build:native`, `test:go` e `test:scripts` | Um commit enviado quebra uma regra, um teste falha ou a revisão das versões venceu |

A formatação de um arquivo preparado por inteiro entra no commit. Se o arquivo
foi preparado em parte (`git add -p`), os trechos restantes ficam de fora; se a
formatação alterar esse arquivo, o commit para e mostra o nome. `npm run check` e
os testes leem a árvore de trabalho, inclusive mudanças ainda não preparadas.
Apagar uma branch remota não roda os testes.
Em um checkout novo, rode `npm run build` antes do primeiro push: os testes de scripts
usam o TypeScript compilado.

O CI repete o Guardião em cada pull request e em cada push na `main`, porque
`--no-verify` ignora os hooks locais. A suíte longa, `./test.sh`, não roda no push.

### Guardião de Documentação

`npm run docs-guard` executa o [modo workspace](../go/cmd/ciel-docguard/main.go) e verifica raiz, limites e links no disco usando o [inventário nativo](../go/internal/projectmap/inventory.go). Não exige staging. Arquivos e pastas na raiz fora da lista permitida bloqueiam a verificação, mesmo quando não versionados. Uma falha do inventário interrompe a verificação.

Se a política bloquear `GIT_INDEX_FILE`, o [Guardian](../packages/coding-agent/prompts/guardian/policy-rewrite.md) orienta a informar o que não foi validado. `-C` não resolve esse bloqueio. Validar o disco não valida o índice temporário nem autoriza alterar o índice real. Se o usuário optar pelo staging real, confira o [escopo autorizado](../AGENTS.md#git). Mostre os caminhos e peça confirmação se o escopo estiver indefinido ou tiver mudado. Preserve alterações alheias e trechos preparados em parte.

`npm run docs-guard pre-commit` aplica as [regras](../go/internal/docguard/) ao índice Git, inclusive a busca de segredos no diff. Os hooks e o CI não iniciam o daemon. Links e segredos de alterações não preparadas ficam fora dessa verificação.

Tanto `workspace` quanto `pre-commit` também conferem os nomes dos `.md` e `.html` na raiz, mesmo que o Git os ignore. Um `session-*.html` solto bloqueia o commit sem que o Guardião abra a exportação. Para liberar, mova exportações pessoais para fora do repositório e guias para `docs/`. O `pre-push` e o CI verificam os commits, não os arquivos locais.

| Regra | Bloqueia |
| --- | --- |
| `raiz` | Arquivo ou pasta fora da lista permitida na árvore verificada, incluindo `.md` e `.html` soltos na raiz em `workspace` e `pre-commit`. |
| `links` | Link local sem destino em `.md` da raiz, `docs/`, `contracts/`, `plan/`, `.github/` e `.ciel/`. |
| `limite` | Fonte Go fora de `go/` ou Rust fora de `rust/`. |
| `segredos` | Nome de arquivo sensível, chave privada, `AIza…` ou `sk-…` em linha acrescentada. URL de banco com senha só avisa. `gitleaks:allow` na linha libera um exemplo. |

A mensagem mostra arquivo e linha, nunca o valor. Falha do Git também bloqueia. Antes de sair com código 1, o Guardião orienta a corrigir as pendências sem tentar burlar o bloqueio.

`go -C go run ./cmd/ciel-docguard commit-msg <arquivo>` exige o documento junto com o
código. O [mapa do projeto](../contracts/README.md#mapa-do-projeto) indica quais
documentos cobrem cada pasta alterada; ao menos um precisa estar no mesmo commit.
Exemplo: mudar `go/internal/policy/policy.go` pede um documento que leva a esse
arquivo ou à pasta dele. Se nenhum documento cobre a pasta, atualize o
`CHANGELOG.md` da raiz ou do pacote.

Testes, `plan/`, decisões, investigações e o roteiro não contam. Se a mudança não
afeta quem lê a documentação, escreva o motivo, com 10 letras ou mais, na mensagem
do commit:

```text
Docs-Impact: none - refatoração sem efeito externo
```

O Guardião confirma que o documento mudou, não que o texto está certo. Merges não
passam por essa regra. Links em código e em comentários HTML são ignorados.

Dois comandos só são conferidos por completo no push:

- `git commit --amend`: o hook vê apenas o que mudou desde o último commit. Ele pode
  pedir um documento que já está no commit original, ou não notar que você o retirou.
- `git cherry-pick`: o Git não roda `pre-commit` nem `commit-msg`.

Para conferir vários commits, use `npm run docs-guard range origin/main..HEAD`.
Cada commit é avaliado com os documentos que ele continha. Um segredo incluído e
removido depois ainda bloqueia, porque continua no histórico. Commits anteriores
ao Guardião só passam pela busca de segredos.

### Build local da CLI

Após `npm ci --ignore-scripts`, use `npm run build` na primeira compilação e
`npm run build:offline` quando já houver catálogos locais. O alvo inclui Go,
`ciel-bash-view` e o daemon `pi-env`. `npm run build:ts` compila só o TypeScript;
na tabela, ele aparece com o nome antigo, `build:ciel:offline`.
Os números abaixo são **anteriores à redução do checkout**. Para comparar só a parte TypeScript,
rode cada comando em um clone separado sem `dist/`, com as mesmas dependências
e os mesmos catálogos. Meça com `time` e `du -sch packages/*/dist`.

| Build offline, Linux, 17/12/2026 | Tempo | Soma de `dist/` | Bundle da CLI |
| --- | ---: | ---: | ---: |
| `npm run build:offline` | 6,01 s | 58 MiB | 9,9 MiB |
| `npm run build:ciel:offline` | 3,89 s | 37 MiB | 9,9 MiB |

Uma execução por clone, sem contar a instalação nem a compilação nativa.
No clone da CLI passaram também `make ciel` com catálogos remotos, os testes
de ponta a ponta
(`node scripts/ciel-smoke.mjs` e `node scripts/ciel-smoke.mjs bin/ciel`)
e o ensaio do mapa. Chord, Durable, o cliente TS de Env, Evals, p2, p4 e web
não foram necessários.

### Base reduzida

Linux, 17/12/2026, Node 24.22.0 e npm 11.19.1. Duas cópias limpas da base
`228910355` com as mudanças locais, antes e depois do corte. Copiamos os
arquivos existentes de `git ls-files -co --exclude-standard`, exceto planos e
exportações pessoais. O inventário do mapa tem [exclusões próprias](../contracts/README.md#mapa-do-projeto).

| Medida | Antes | Depois |
| --- | ---: | ---: |
| Arquivos copiados, incluindo documentação | 9.476 | 2.390 |
| Entradas em `package-lock.json` | 590 | 323 |
| Pacotes instalados por `npm ci` | 455 | 229 |
| `node_modules` da raiz | 802 MiB | 335 MiB |
| Instalação com cache npm local | 6,36 s | 3,93 s |
| `make ciel-offline` | 15,52 s | 16,91 s |
| `make check` | 13,91 s | 6,71 s |
| Soma de `dist/` / bundle da CLI | 37 / 9,9 MiB | 37 / 9,9 MiB |
| Arquivos em `overview` | 9.274 | 2.373 |
| `overview` frio: tempo / pico de RSS | 5.493 ms / 304 MiB | 1.367 ms / 220 MiB |
| `overview` quente: tempo / pico de RSS | 696 ms / 230 MiB | 190 ms / 171 MiB |
| Mensagem inicial de sistema, caracteres | 26.966 | 20.524 |

Usamos `npm ci --ignore-scripts --offline --no-audit --no-fund`, catálogos
locais, cache do daemon e compilação nova de `ciel-bash-view`. Uma execução
por árvore, sem `dist/` anterior. Outra cópia reduzida levou 3,23 s, 15,55 s e
4,56 s para instalar, compilar e verificar. O corte reduziu as dependências
em 58% e o contexto inicial em 24%. Não observamos ganho no build nativo.

Para medir o mapa isoladamente, inicie duas sessões no mesmo perfil temporário,
sem extensões, com `--tools read,ciel_map` e um provedor local que pede
`overview` e encerra. Conte os caracteres de `messages[0].content` e meça do
primeiro pedido até receber o resultado no provedor. A segunda sessão reutiliza
o índice. O RSS soma a CLI e os descendentes amostrados a cada 100 ms e nos
pedidos; pode contar páginas compartilhadas mais de uma vez.

## Mapa do projeto

Após `npm run build:native`, rode `go -C go test -race -cover ./internal/projectmap ./cmd/ciel-map`.
Os testes comparam o grafo incremental com uma varredura limpa após edições,
movimentações, exclusões e alterações de aliases, manifestos e arquivos gerados.
Cobrem também concorrência, rollback, cancelamento e perda do daemon.
`npm run test:integration` exercita a ferramenta pelo provedor simulado nos três modos.

Referência anterior à redução, Linux, sem provedor: com 9.356 arquivos, a primeira
consulta `overview` levou 5,75 s com quatro analisadores, contra 20,67 s com
um. Pico de RSS observado de 144 MiB (máximo individual, não soma dos processos).
Consultas seguintes sem edição levaram 0,35–0,49 s. A resposta de `overview`
ocupou 286 bytes antes de adicionar os dois contadores de imports.

Ao reabrir com sete mudanças e 9.358 arquivos, `overview` levou 0,70 s e
331 bytes. Foram resolvidas 37.079 de 37.346 referências classificadas como
locais (99,3%, sem contar externas ou inferências de build). Essa fração não
mede imports que o parser deixou de detectar. Após deduplicação, sobraram 265
pendências, mesma contagem do Project Map de referência. O `scan --no-history`
externo levou 15,79 s e 106 MiB, incluindo geração de HTML e JSON e mais 20
arquivos em `.pi` e `build`. Os trabalhos não são idênticos.

Tamanho do índice em 17/12/2026, cópia de `map.sqlite` deste checkout com 2.378
arquivos. Antes: 4,6 MB, com 568 de 1.126 páginas livres e uma varredura antiga
de 497 KB com a lista completa da redução do checkout. Depois de abrir com
`auto_vacuum` incremental, resumir as varreduras antigas e consultar `overview`:
1,15 MB, 281 páginas e nenhuma livre. Os totais passaram de 29,5 MB e 628 mil
linhas para 20,3 MB e 537 mil linhas de código, mais 28 assets (9,1 MB) listados
sem leitura.

### Investigação em Implementação

No checkout de 17/12/2026, `go/internal/session` continha apenas `state.go`.
O [teste de regressão](../packages/coding-agent/test/suite/agent-session-modes.test.ts)
cria também `doc.go` em um diretório temporário. Com `limit: 1`, a primeira
página de `files` traz só `doc.go`. A segunda usa `offset: nextOffset` e
encontra `state.go`. `find`, `grep` e `read` confirmam a definição de `State`.

Antes do corte, sem provedor, `files` com índice frio levou 5,42 s para
9.437 arquivos. `symbols` e `impact` levaram 501 e 348 ms. Com o caminho
conhecido, `find` levou 15 ms e as duas buscas `grep` levaram 12 ms cada.
Ambos os caminhos localizaram `State` e seus consumidores `go/internal/rpc/state.go`
e `go/internal/server/chats.go`. A leitura direta confirmou os campos `sessionId`
e `messageCount`. Os tempos são de chamadas individuais, com caches distintos.

O [ensaio atual](#ensaio-da-fase-7) inclui os dez casos da referência abaixo.

| Referência antes do corte, base `228910355` com mudanças locais | Mapa (ms / chamadas) | Busca direta (ms / chamadas) |
| --- | ---: | ---: |
| `State`, índice novo | 10.455 / 3 | 472 / 3 |
| `State`, índice reaproveitado | 1.592 / 3 | 486 / 3 |
| `CielPreferences` e consumidores do módulo | 1.625 / 3 | 480 / 3 |
| SDK → `AgentSession` → modo | 1.067 / 2 | 463 / 3 |
| Daemon Rust: `main.rs` → `text.rs` | 1.052 / 2 | 489 / 3 |

As dez sessões passaram sem erro de ferramenta nem evidência esperada ausente.
As duas estratégias encontraram os dois consumidores Go e os seis imports
de `ciel-mode.ts` em `src` (incluindo o novo `ciel-delegate.ts`). Antes da
análise Rust, `trace` não encontrava a ligação declarada por `mod text;`.
O [teste do parser](../go/internal/projectmap/rust_test.go) cobre essa ligação,
módulos aninhados, `#[path]` e a atualização de índices antigos sem edições fictícias.

Tempos totais da amostra anterior, incluindo inicialização e instrumentação;
o build e a carga concorrente da máquina afetam a comparação. `modelMs`
ficou entre 97 e 138 ms. O simulador não informa tokens, cache ou custo
(zeros no relatório). RSS somado da CLI e descendentes, amostrado a cada
100 ms e nos pedidos ao provedor: 120–123 MiB antes das ferramentas,
152–154 MiB de pico na busca, 332 MiB no mapa frio e 254–275 MiB no
aquecido. Nenhum PID observado continuou presente 100 ms após a saída.
O RSS pode contar páginas compartilhadas mais de uma vez.

Decisão: usar leitura ou busca dirigida quando há um alvo conhecido.
O mapa ajuda a seguir relações indiretas e economizou uma chamada em cada
`trace`. A escolha autônoma e o custo real exigem o ensaio com provedor
configurado antes de mudar a seleção padrão.

### Ensaio da fase 7

Após `npm run build` ou `npm run build:offline`, rode `npm run investigate` na raiz
com `ps`, `rg` e `fd` no `PATH`. O [roteiro](../scripts/ciel-investigation.mjs)
inicia 14 sessões em Implementação sem extensões nem shell, em perfil temporário, com
`CIEL_EXECUTOR=rust`, modelo local `fixture/local` e esforço desligado.
As chamadas e as respostas finais são prescritas. As leituras, o mapa,
a delegação e a persistência são reais.

| Árvore reduzida, 17/12/2026 | Tempo total | Chamadas do pai | Caracteres de resultados no pai | Pico de RSS |
| --- | ---: | ---: | ---: | ---: |
| “analise o projeto ciel”, roteiro com README | 561 ms | 7 | 5.773 | 156 MiB |
| Pedido guiado, roteiro com `docs/ciel.md` | 550 ms | 7 | 5.282 | 160 MiB |
| Escrita da sessão e leitura do histórico, solo | 423 ms | 2 | 1.202 | 155 MiB |
| Mesmas perguntas, duas tarefas delegadas | 459 ms | 1 | 302 | 179 MiB |

Os dois primeiros roteiros verificaram manifesto, build nativo, SDK, estado Go,
daemon e gravação do JSONL. A versão guiada leu 491 caracteres a menos.
Na [sessão real anterior](../plan/ciel-base-enxuta-fase-7.md#1-o-que-a-sessão-demonstrou),
só as duas leituras de documentação somaram 32.800 caracteres. O ensaio
demonstra que é possível reunir as evidências com leituras menores; não mede
se um modelo escolheria esses trechos ou produziria a resposta esperada.

Os filhos leram mais 1.202 caracteres ao todo. Ambos concluíram com `ok` e
o mesmo `parentCall`. Houve uma sessão persistida e a retomada recuperou o
mesmo ID e número de mensagens. Para detectar dupla contagem, cada pedido
simulou 10 tokens de entrada e 2 de saída: 40/8 nos filhos, 60/12 no total.
Cache e custo são zero na simulação. Delegar reduziu o texto recebido pelo
pai, mas aumentou o trabalho total neste exemplo.

| Pares alternados | `read,ciel_map` (ms / chamadas) | `read,ls,find,grep` (ms / chamadas) |
| --- | ---: | ---: |
| `State`, índice frio | 1.872 / 3 | 459 / 3 |
| `State`, índice quente | 735 / 3 | 468 / 3 |
| Consumidores de `ciel-mode.ts` | 737 / 3 | 472 / 3 |
| SDK → sessão → modo | 587 / 2 | 455 / 3 |
| Rust: `main.rs` → `text.rs` | 582 / 2 | 458 / 3 |

Uma execução por linha. Pico de RSS de 253 MiB no mapa frio, 194–203 MiB
no quente e 151–157 MiB nas buscas. Nas 14 sessões, `modelMs` variou de 89 a
225 ms; nenhum processo observado permaneceu após 100 ms. Nenhum erro de
ferramenta, trecho obrigatório ausente, omissão ou fonte desconhecida pelo
[avaliador](../scripts/ciel-investigation-score.mjs). Ele testa padrões específicos;
um nome de arquivo encontrado não comprova todas as afirmações sobre ele.

**Etapa 7.3 — comparação autônoma pendente.** Use um perfil novo criado com `mktemp -d`
sob `$TMPDIR`, sem `projects/`, configurado com credenciais exclusivas de
avaliação. Defina `PERFIL`, `MODELO` (`provedor/id`), `ESFORCO`, `USD` e
`SEGUNDOS` (1 a 600 por sessão). O script não herda chaves do ambiente.

```sh
npm run --silent investigate -- --live --profile "$PERFIL" --model "$MODELO" \
  --thinking "$ESFORCO" --usd "$USD" --seconds "$SEGUNDOS"
```

Guarde o JSONL da saída para revisar respostas, fontes, omissões, tarefas,
tokens, cache e custo (`provider` ou `estimate`). As sessões temporárias
são apagadas ao final. O [ensaio](../scripts/ciel-investigation.mjs) confere o limiar em USD antes do
próximo cenário e, com `--live`, a cada segundo durante a execução. Ao detectar
que o acumulado alcançou o limiar, envia `SIGTERM` ao processo filho. Custo ainda
não registrado e chamadas em curso podem ultrapassá-lo: não é teto de gasto. Se o custo não estiver disponível, o
ensaio para. O caminho `--live` e a parada foram testados com um provedor
local. Diferencie o índice do mapa do cache do provedor. Em execução real,
as respostas dos filhos ficam no lote, mas suas leituras não são observáveis
pelo pai. Atribua evidência só após conferir as fontes.

### Prompts de sistema

Em 17/12/2026, comparamos a base `3856a8ce1` com os novos
[recursos internos](../packages/coding-agent/prompts/). O total de `messages[0].content`
caiu de 98.928 para 78.420 caracteres (20,7%). Os 18 pedidos ficaram menores
e mantiveram os mesmos nomes de ferramentas na mesma ordem. Veja as
[medições por modo e seção](../plan/ciel-prompts-fase-7.md#medições-de-17122026).

Para repetir a comparação, compile cada revisão com os mesmos catálogos e
use o mesmo caminho de checkout e de projeto, pois ambos aparecem no prompt.
Configure um provedor local como no [smoke da CLI](../scripts/ciel-smoke.mjs).

1. Use um projeto mínimo com `package.json` vazio (`{}`), sem `AGENTS.md`.
   Crie um perfil temporário para cada combinação de `ask`, `plan` e `build`
   com `gpt-6`, `claude-4`, `qwen3`, `glm-5`, `deepseek-v4` e `local`.
2. Em `-p --no-extensions`, selecione o modo com `/ask`, `/plan` ou `/build` e envie
   `Avalie.` com `--continue`. Para o padrão `build`, envie o pedido diretamente
   com `--no-session`. O provedor deve devolver a mesma resposta fixa.
3. No primeiro pedido ao provedor, registre o comprimento do texto de sistema
   e a lista `tools[].function.name`. Compare cada par de modo e modelo.

O teste mede o texto de sistema, sem os esquemas das ferramentas. O valor de
20.524 caracteres da [base reduzida](#base-reduzida) inclui o contexto do
repositório. Os dois ensaios não medem custo nem qualidade da resposta.

Em 17/12/2026, a estrutura do oh-my-pi e o CodeMode padrão foram medidos com
as extensões embutidas carregadas (sem `--no-extensions`), somando os seis
modelos de cada modo. "Texto" é `messages[0].content`; "ferramentas" é o JSON
de `tools`.

| Modo | Texto antes | Texto depois, sem CodeMode | Texto depois, padrão com CodeMode | Ferramentas antes → padrão |
| --- | ---: | ---: | ---: | ---: |
| Análise | 24.152 | 24.380 (+0,9%) | 27.404 | 29.448 → 32.304 |
| Planejamento | 24.542 | 24.230 (−1,3%) | 27.254 | 29.448 → 32.304 |
| Implementação | 31.250 | 30.932 (−1,0%) | 35.558 | 28.764 → 38.574 |

Com as mesmas ferramentas, o texto ficou praticamente igual. O CodeMode padrão
acrescenta cerca de 770 caracteres de texto e 1.600 de esquema por pedido em
Implementação (cerca de 600 tokens estimados); em Análise e Planejamento, o
`ciel_consulta` acrescenta cerca de 500 e 480. Antes da mudança, `--tools +codemode`
custava o mesmo. `npm run investigate` usa listas fixas de ferramentas e não
muda com o padrão.

## Escolher a suíte

| Comando | Quando usar |
| --- | --- |
| `npm run test:go` | CLI, configuração, histórico, memória, métricas, governança, aprovações, RPC, executor e servidor local. |
| `npm run test:race` | Mudanças em concorrência, cancelamento ou encerramento de processos Go. |
| `npm run test:integration` | Conversa, ferramentas, aprovações, seleção de modelo e retomada entre Go e TypeScript. |
| `npm run test:web` | Build React, tipos, replay SSE, componentes e integração HTTP/RPC com o terminal. |
| `npm run test:rust` | Testes do visualizador Bash e do daemon via `cargo test --locked`. |
| `npm run test:contract` | Compilação do daemon, leitura tripla, quatro suítes locais de Env e ponte e mapa Go com `-race`. |
| `npm run toolchain` | Versões de Go, Rust, Node e npm e módulos npm instalados. As outras tarefas de Go e Rust já o chamam. |
| `npm run toolchain:fresh` | Prazo da revisão das versões, sem rede. O push e o CI o usam. |
| `npm run hooks` | Ativa os [hooks do Git](#hooks-do-git) sem compilar. |
| `npm run check` | Biome, TypeScript e verificações do repositório. |
| `npm run check:go` | Formatação Go e `go vet`. |
| `npm run lint` | `check:go`, `check`, staticcheck, Clippy sem avisos, módulos Go em ordem e formatação do visualizador Bash. O daemon vem do Pi e não é reformatado. |
| `npm run test:dev` | A conversa do smoke no código-fonte, pelo `./scripts/ciel-dev.sh`, em perfil temporário. |
| `npm run verify:cli` | `lint`, `test:race`, `test:rust`, `test:contract`, `test:integration` e `test:dev`. |
| `npm run verify` | `verify:cli` e `test:web`. |
| `npm run coverage` | Cobertura dos testes Go, da CLI e do servidor instrumentados, em relatórios separados. |

`npm run verify` cobre a migração do Ciel. A suíte mais ampla de `packages/*`
usa `./test.sh` e precisa de `rg` e `fd` no `PATH`. Consulte as
[regras de testes](../AGENTS.md) para as suítes herdadas.

### Workers do Vitest

Em `packages/coding-agent`, os arquivos de teste compartilham processos
(`isolate: false`). Um módulo é carregado uma vez por processo, não por arquivo,
e um teste pode afetar o arquivo seguinte.

- Use `vi.stubEnv`, `vi.stubGlobal` e `vi.spyOn`, desfeitos depois de cada teste.
  Nunca atribua valores a `process.env`.
- Não conte todas as chamadas de um módulo que outros arquivos também usam, como
  `vi.spyOn(lockfile, "lock")` seguido de `toHaveBeenCalledTimes`. Filtre as
  chamadas pelos seus próprios argumentos.
- Um `afterEach` ou `afterAll` no topo de um módulo de apoio vale só para o primeiro
  arquivo que o importa. Registre com `afterEachTest`, `afterEachFile` ou
  `beforeEachFile`, de [`vitest.support-hooks.ts`](../vitest.support-hooks.ts).
- Desfaça no próprio teste ou suíte a alteração de um método de classe compartilhada.

[`vitest.shared-setup.ts`](../vitest.shared-setup.ts) restaura ambiente, pasta de
trabalho e temporizadores reais depois de cada arquivo.

Um arquivo roda isolado, no projeto `*-isolated` do pacote, em dois casos:

- chama `vi.mock` ou `vi.doMock`, o que `isolatedTestFiles` em
  [`vitest.base.ts`](../vitest.base.ts) detecta sozinho;
- depende de um módulo que nenhum outro arquivo usou, como cache, contador ou
  registro preenchido no primeiro uso. Marque com `// vitest: isolated (<motivo>)`
  depois do comentário inicial. Prefira tornar o teste independente desse estado.

Para rodar um arquivo isolado em `packages/coding-agent`, acrescente
`-c vitest.isolated.config.ts` ao comando do Vitest. Sem isso ele responde
"No test files found".

Se um teste passa sozinho e falha na suíte, procure um vazamento de um arquivo
anterior no mesmo processo ou uma dependência de módulo recém-carregado.

## O que deve acontecer

### CLI e sessão

O [teste de integração](../scripts/ciel-smoke.mjs) cria dois perfis temporários,
com credenciais distintas. O provedor deve receber a chave fictícia do Ciel.
O teste verifica o isolamento do atualizador e executa a seguinte sequência:

1. A CLI TypeScript escreve e lê `sample.txt`, recebe `smoke-ok` e salva a sessão.
2. `-p` seleciona Planejamento, retoma o ramo e recebe do provedor uma tentativa de
   escrita não declarada. A operação falha e o arquivo não aparece. O teste
   confere que a recusa continua no resultado da ferramenta e que o aviso do
   Guardian chega ao fim da conversa sem alterar o prefixo já enviado. A CLI Go
   recupera o mesmo ID, arquivo e número de mensagens com `state --continue`,
   confirma Planejamento e volta à Implementação sem consultar o modelo.
3. `ciel prompt` envia dois turnos. O provedor recebe o primeiro no contexto
   do segundo. Uma conversa com `--no-session` começa sem esse histórico.
4. `--json` entrega eventos até `agent_settled`, sem respostas internas do RPC.
   Em Unix, `SIGINT` interrompe uma resposta pendente, retorna código 130
   e impede o envio da mensagem seguinte. A conversa salva pode ser reaberta.
5. Uma chamada com `--model` e `-p` passa pela entrada Go e chega ao modelo
   alternativo da CLI TypeScript.

Para verificar a CLI TypeScript com o avaliador Go, rode `npm run build:native` seguido
de `node scripts/ciel-smoke.mjs`. A suíte de ferramentas requer `ciel-policy`
mesmo quando a entrada principal é Node.

O smoke executa o bundle `packages/coding-agent/dist/bundle`, não o código-fonte:
rode `npm run build:offline` antes, ou ele testa o build anterior. Sem argumento, o
script cobre só a CLI TypeScript. Os passos da CLI Go acima, além de `history`,
`metrics`, `digest` e `memory`, só rodam com o caminho do binário:
`CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs bin/ciel`, o mesmo que
`npm run test:integration` executa.
`npm run test:dev` roda a mesma conversa no código-fonte, sem bundle: usa a opção
`--source` do script, que abre a CLI e o RPC pelo `./scripts/ciel-dev.sh`. Ele
recompila antes o Go e o Rust que mudaram e não cobre a CLI Go, que usa o bundle.

### Terminal interativo

Para verificar a apresentação sem chamar um provedor, a partir da raiz:

```sh
cd packages/coding-agent
../../test.sh node ../../node_modules/vitest/dist/cli.js --run \
  test/tool-execution-component.test.ts test/footer-width.test.ts \
  test/ciel-plans.test.ts test/ciel-theme.test.ts
```

Os testes simulam argumentos parciais, erro de comando, leitura limitada,
paginação do mapa e retomada sem o processo do mapa. O rodapé deve separar
o custo acumulado da sessão do pedido atual, inclusive ao trocar de ramo.
Os testes de planos conferem a biblioteca por projeto, a exportação para
`plan/` e a conversão de fases e tabelas largas; o teste de tema confirma a
paleta `ciel`. `tool-group.test.ts` cobre o agrupamento de leituras e buscas,
`request-metrics.test.ts` cobre a linha de métricas por pedido e
`custom-editor-status.test.ts` confirma a barra renderizada pelo editor com
coordenadas de mouse ajustadas. No terminal interativo, vale verificar que a
barra acompanha o editor, que o painel de tarefas some ao concluir tudo e que
`/` mostra uma única linha `skill:` expansível.

Em Linux com Bash 5+, `npm run test:integration` também executa os
[testes de visualização do Bash](../packages/coding-agent/test/bash-view.test.ts).
Eles comparam Node e Rust com escrita única, `pipefail`, `errexit`, comandos
pulados, prefixos, expansão do original e execução sem o visualizador.

Validação manual em Linux com `tmux`, perfil temporário e provedor local:
`overview`, `impact` de `lib.ts`, leitura parcial de `main.ts`, um comando
Bash e leitura de um arquivo ausente. `impact` encontrou `main.ts`. O rodapé
mostrou cinco chamadas e um erro. **Ctrl+O** revelou os detalhes e
`ciel --continue` restaurou os resultados e as durações sem repetir as chamadas.

Com o provedor local, `tasklist` mostrou a contagem e a etapa em andamento.
Em `ask_question`, a opção “Escrever outra resposta” enviou “Markdown” ao
provedor. A consulta de tarefas (hoje `/tasks`) mostrou as duas etapas sem nova chamada e `--continue`
restaurou a etapa em andamento. `ciel metrics` registrou duas ferramentas e
nenhuma aprovação. Os testes de modos cobrem também Esc (sem resposta),
cancelamento da execução, RPC sem interface, troca de ramo e compactação.

Na revisão dos diálogos, o teste em `tmux` confirmou a escolha em 80 colunas,
o foco inicial em **Negar** e a opção **Permitir uma vez** em 80 e 55 colunas.
A escrita foi conferida em disco. Em 110 colunas, `--continue` recuperou a
resposta e a tarefa em andamento.

### Delegação e retomada

`npm run test:integration` inclui os [testes com provedor simulado](../packages/coding-agent/test/suite/agent-session-delegate.test.ts).
Eles verificam sessões concorrentes, diretórios e links, leitores, modelos
permitidos, limite de fila, Planejamento, falha parcial, orçamento, prazo e cancelamento.
O [teste Go](../go/internal/metrics/events_test.go) confere a correlação e a soma
única do consumo.

No `tmux`, com perfil temporário, `CIEL_EXECUTOR=rust` e `--tools +ciel_delegate`,
o provedor local solicitou um `edit`, um `trace` e duas leituras delegadas.
Em 112 colunas, apareceram o diff, o caminho numerado, o andamento dos filhos
e a resposta em streaming. **Ctrl+O** exibiu as duas respostas, inclusive em
62 colunas. No segundo lote, **Esc** interrompeu dois filhos após a leitura e
impediu o envio do terceiro. Os seis processos adicionais (`ciel-policy`,
`ciel-executor` e `pi-env` por filho) já tinham saído na verificação após
350 ms. Após fechar o terminal, nenhum PID observado permaneceu.
`--continue --tools read` em 82 colunas restaurou os resultados sem novos
pedidos. `metrics` registrou duas tarefas `ok` e três `cancelled`.

### Leitores Go opcionais

Com o checkout compilado, na raiz, rode `node scripts/ciel-readers.mjs`.
O [ensaio](../scripts/ciel-readers.mjs) usa perfil temporário e provedor local.
Compara `CIEL_GO_READERS=1` sem configuração adicional com `--tools` e
`defaultTools`, verifica exclusões, sessões em memória, variável ausente ou
inativa e inicialização sem binário ou com manifesto inválido. Em Análise devem aparecer `ciel_history`
e `ciel_metrics`, sem Bash nem escrita. O conteúdo de controle não deve
voltar nos resultados. Com tmux, acrescente `--tui` para conferir a retomada
no terminal. Não é necessário alterar o perfil pessoal.

Em 21/12/2026, as duas declarações somaram 676 bytes de JSON no provedor
local, idênticas nas três formas de seleção. Sem a variável, nenhuma das duas
foi declarada. O tamanho não mede tokens nem preço. Passaram o ensaio com
`--tui`, os smokes Node e Rust, quatro pacotes Go com `-race` e 245 testes
TypeScript direcionados, incluindo retomada, árvore, clone, fork e compactação.

### Governança e aprovações

O [replay sanitizado](../go/internal/approval/replay_test.go) preserva a ordem, a
hierarquia dos alvos e as classes de risco, não executa comandos históricos.
Execute na raiz `go -C go test -race -count=1 -run TestReplayDirectoryReviews ./internal/approval`.
Nesse cenário foram **29 → 11 diálogos (62,1% a menos)**: 5 concessões,
18 reutilizações, 6 revisões Bash e 3 bloqueios mantidos. Não é uma estimativa
para outras sessões.

```sh
npm run build:native
go -C go test -race -cover ./internal/policy ./internal/approval ./cmd/ciel-policy
cd packages/coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-governance.test.ts
```

Os [casos de conformidade](../go/internal/policy/policy_test.go) usam índices Git
temporários, hooks, scripts npm e links simbólicos. Reproduzem os cenários
de Bash e arquivos do `ciel-pi`. Os [testes de aprovação](../go/internal/approval/gate_test.go)
disputam uma mesma autorização entre respostas concorrentes e mudam o destino
de um link durante a espera.

`go -C go test ./internal/policy -run TestInvestigation` passa os 20 comandos da
investigação original a `Evaluate` como texto. No cenário sem índice Git,
o resultado passou de 16 permissões, 3 pedidos de aprovação e 1 revisão para
2 permissões, 17 pedidos e 1 revisão. Os dois casos permitidos são remover um
arquivo local não versionado e movê-lo para a área temporária. Há controles
adicionais de leitura e de comandos Git. Os padrões para programas de
interpretadores são heurísticos; a política não executa nem interpreta esses programas.

Na [sessão real com modelo simulado](../packages/coding-agent/test/suite/agent-session-governance.test.ts),
os testes verificam os bytes em disco após cancelamento, recusa e troca de ramo.
Também exercitam MCP direto e pelo CodeMode, ausência do binário e resposta
com ID incorreto. O teste de integração da CLI usa `--no-extensions`: recusa
a edição de um arquivo gerado sem interface, abre o RPC, envia uma resposta
duplicada, reinicia o processo, reabre a recusa e cancela a revisão. O teste
também envia `value: "approve"` ao diálogo `approval` e verifica que o arquivo
não existe. Só a última tentativa, com `decision: "approve"`, cria o arquivo.

### Modos e modelos

Uma rejeição de submissão assíncrona sem tratamento durante streaming podia
encerrar a TUI. A [regressão](../packages/coding-agent/test/suite/mode-transition.test.ts)
exercita Enter e Alt+Enter, compactação, retry, as seis transições e a
persistência só após aplicação. Em `packages/coding-agent`, execute:

```sh
node ../../node_modules/vitest/dist/cli.js --run test/suite/mode-transition.test.ts test/suite/plan-tracking.test.ts
```

Para conferir na [TUI isolada](../.ciel/skills/interactive-testing.md), mantenha
uma resposta local aberta. Envie `/instructions off` e depois `/plan`:
o erro deve aparecer sem encerrar o processo, e o rodapé deve indicar a
pendência. Libere a resposta e confira Planejamento. Em outro pedido, envie
`/ask` e Esc. Retome com `--continue`: Análise deve estar ativa sem
uma inferência adicional causada pela troca.

Os [testes de modos](../packages/coding-agent/test/suite/agent-session-modes.test.ts)
comparam as declarações recebidas pelo modelo simulado com as operações
realmente executadas. Cobrem ferramentas substituídas, chamadas aninhadas,
recarga, compactação, retomada, troca de ramo e falha de gravação da escolha.
Conferem que Análise e Planejamento declaram `ls`, `find` e `grep` e que a volta à
Implementação, inclusive após retomar a sessão, desativa só as ferramentas que o modo
ativou.
Também verificam o prompt personalizado, a mudança de família e a busca
de skills sem expor itens desabilitados. O carregador deve preservar o texto
durante o turno, incorporar alterações no seguinte e identificar o caminho de
um recurso ausente ou vazio. Seções reservadas devem rejeitar colisões mesmo
quando o prompt atual não as exibe.

Para conferir também descoberta MCP, confiança e navegação da documentação,
em `packages/coding-agent`:

```sh
node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-mcp.test.ts \
  test/mcp-extension.test.ts test/trust-selector.test.ts test/documentation.test.ts
node ../../node_modules/vitest/dist/cli.js --config vitest.isolated.config.ts \
  --run test/startup-ui-program-status.test.ts
```

A [suíte Qwen](../packages/coding-agent/test/qwen-levels.test.ts) captura os
parâmetros em `onPayload` e interrompe o envio antes da rede. Verifica os
quatro provedores, a sobreposição do catálogo local e `CIEL_QWEN=0`. Isso
valida o pedido produzido pelo runtime, não a resposta do serviço remoto.

### Histórico, memória e métricas

```sh
go -C go test -race -cover ./internal/{history,metrics,memory,storage,digest} ./cmd/ciel
```

Os [testes do índice](../go/internal/history/index_test.go) apagam o banco temporário
e comparam a reconstrução com a árvore original, incluindo ramos, edição de
contexto e compactação. Também interrompem uma linha maior que 64 KiB e
disputam a atualização em conexões independentes. Para provocar `SQLITE_FULL`,
o teste limita `max_page_count` ao tamanho atual do banco. O índice anterior
precisa permanecer legível e a consulta deve recuperar as 500 entradas depois
de levantar o limite.

Os [testes de métricas](../go/internal/metrics/events_test.go) usam marcadores em
mensagens, nomes de extensões, erros, identificadores e argumentos. Conferimos
a ausência desses dados no relatório e no arquivo SQLite de histórico. Os
[testes de memória](../go/internal/memory/memory_test.go) verificam isolamento entre
perfis e caminhos com a mesma codificação de pasta, persistência, permissões
e escritas concorrentes.

A integração compara IDs, pais, chamadas e resultados do índice com o JSONL
gravado pelo runtime. O provedor local recebe a nota somente com `--memory`.
A nota sobrevive à reconstrução e uma nota ausente impede o envio.
O [teste do digest](../go/internal/digest/note_test.go) exige que o texto filtrado
preserve o pedido e remova a nota com qualquer um dos dois prefixos conhecidos.

### Concorrência e falhas

Os [testes do executor](../go/internal/executor/client_test.go) intercalam chamadas,
derrubam o daemon entre escrita e confirmação e simulam versões incompatíveis.
O relógio virtual de `testing/synctest` verifica o prazo de 30 s de silêncio
e o bloqueio da entrada sem esperar esses prazos em tempo real.

Os [testes RPC](../go/internal/rpc/client_test.go) usam subprocessos controlados
para inverter respostas, antecipar `agent_settled`, simular novas tentativas,
interromper um registro JSONL e travar o processo. Um cancelamento confirmado
permite reutilizar o cliente. Sem confirmação, a conexão deve ser descartada.
O [contrato de estado](../testdata/rpc/state.jsonl) também verifica a omissão de
cabeçalhos privados.

Para reproduzir os casos críticos sem cache de testes:

```sh
go -C go test -race -count=1 -timeout 30s -v ./internal/rpc \
  -run 'Test(CancelAndReuse|UnconfirmedAbortStopsSession|LostProcess|IndependentSessions)$'
```

O [servidor](../go/internal/server/http_test.go) é testado com `httptest`. O
[teste do comando](../go/cmd/ciel-server/main_test.go) abre uma porta temporária,
faz uma requisição local e solicita o encerramento pelo contexto Go.

O [smoke web](../web/smoke.mjs) usa um perfil temporário e um provedor local.
Exercita web → terminal → web, descoberta de uma sessão criada no terminal,
modelo por conversa, troca de modo, projetos, perda do JSONL, HTTP 401 e
recuperação após 503. Confere efeitos no disco, ordem das aprovações,
replay de decisão, observador, desconexão e shutdown com um pedido aberto.
Os [testes Go](../go/internal/server/web_test.go) isolam expiração, disputa de
32 decisões, falta de interface e normalização da compactação. O cliente
reproduz as [17 capturas SSE](../web/contract/fixtures) nos três canais.

### Leitura e executor Rust

Antes do corte, `make test-contract` passou em 86 testes de Env. A nova suíte
passou em 53 antes da remoção e em 59 após ampliar os casos de conexão,
arquivos, processos, cancelamento, janela de saída, monitoramento e 1.500
passos com semente. A [matriz de contratos](../contracts/README.md#correspondência-dos-testes-locais-de-env)
identifica as interfaces retiradas e os testes Go complementares. O suporte
de protocolo é carregado do fonte e dispensa `packages/env/dist`.

O [teste de leitura](../scripts/ciel-read-contract.mjs) compara Node, o adaptador
de referência e a ponte Go/Rust em 15 casos de texto, incluindo BOM,
CRLF, UTF-8 inválido, caractere dividido entre blocos e arquivo de 8 MiB.
Também compara uma imagem, três erros, cancelamento de stream e de `readText`
e reutilização do executor.

```sh
npm run build:native
CIEL_EXECUTOR=rust node scripts/ciel-read-contract.mjs --bench
```

Em Linux, medianas de nove leituras de 8 MiB após aquecimento, com o daemon
de desenvolvimento em 17/12/2026:

| Caminho nativo | Node | Go/Rust | RSS de Node + Go + Rust |
| --- | ---: | ---: | ---: |
| Transferência do arquivo em blocos | 6,0 ms | 25,3 ms | 166,2 MiB |
| Seleção no daemon (`readText`) | 6,4 ms | 2,7 ms | 144,0 MiB |
| Repetição de `readText` | 7,5 ms | 3,5 ms | 146,0 MiB |

O RSS é a soma de uma amostra após o ensaio, sem o daemon de referência.
Na repetição: Node 126,5, Go 5,5 e Rust 14,0 MiB. Não mede pico ou memória
exclusiva. O aquecimento passou de 9 para 15 casos. O arquivo de 8 MiB tem
uma linha longa; o resultado não representa a latência de todos os arquivos.

Para comparar as sete ferramentas Linux, rode
`CIEL_EXECUTOR=rust node scripts/ciel-executor-bench.mjs` após `npm run build:offline`.
O script alterna a ordem e compara respostas, diffs e bytes gravados em uma
pasta temporária. Para Bash compara só o conteúdo, pois a duração varia.
Medianas em ms, nove repetições após aquecimento, uma ponte persistente:

| Ferramenta | Node / Go-Rust, 1 arquivo de 2.056 B | Node / Go-Rust, 512 arquivos, alvo de 1.048.584 B |
| --- | ---: | ---: |
| `read` | 0,58 / 0,90 | 1,76 / 1,20 |
| `ls` | 0,20 / 0,81 | 13,81 / 12,35 |
| `find` | 8,22 / 10,52 | 8,05 / 10,20 |
| `grep` | 8,45 / 10,62 | 10,30 / 13,07 |
| `bash` | 5,82 / 10,86 | 5,95 / 10,90 |
| `write` | 0,24 / 0,43 | 1,45 / 64,23 |
| `edit` | 0,43 / 0,90 | 8,74 / 75,15 |

RSS conjunto de 86,8 MiB no início e 176,3 MiB após a última edição.
O tempo inclui a ponte e o trabalho da ferramenta; não isola a serialização.
Node continua padrão nas sete: venceu nos casos pequenos e em cinco grandes.
Para comparar a leitura e listagem grandes, use `CIEL_EXECUTOR=read,ls`.
Os dados não justificam manter uma segunda integração nativa via N-API.

Os [testes de sessão](../packages/coding-agent/test/suite/agent-session-executor.test.ts)
comparam buscas, listagens, diffs e bytes gravados, exercitam timeout,
cancelamento e reconexão, e verificam o inventário Git. O teste de sudo
simula a execução privilegiada. Em Linux, um executável simulado confirma os
argumentos de PowerShell. A execução real requer Windows. A integração da CLI
confere que `-p` e `ciel prompt` mostram o mesmo inventário sem chamar o modelo.

Para testar autenticação real no Linux com Docker, após o build do TypeScript
e `npm run build:native`, rode `sh scripts/ciel-askpass.sh`. A construção da
imagem Debian trixie instala `sudo`. O teste roda sem rede, com uma conta e
senha descartáveis no contêiner. Verifica que o auxiliar local foi chamado,
`id -u` retornou `0` e a senha não apareceu no resultado ou nas decisões.

No Windows, compile os binários nativos e rode, em `packages/coding-agent`:

```powershell
node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-executor.test.ts -t PowerShell
```

Confirme que o caso de disponibilidade comparou `Write-Output 'ciel'` com
o executável real nos dois caminhos. Em Linux, esse caso verifica a recusa
por plataforma e o teste com executável simulado cobre os argumentos.

## Análise local de sessões e ferramentas

Após `npm run build:offline`, execute na raiz os comandos do [package.json](../package.json).
Os relatórios usam o `dist` compilado. Os analisadores em Python e os cenários de edição
usam `python3` (3.10 ou superior, biblioteca padrão), não a CLI do Ciel.

```sh
npm run stats:audit -- --session-dir /caminho/das/sessoes
npm run stats:reads -- --session-dir /caminho/das/sessoes --session ID --branch ENTRADA
node --test scripts/session-stats.test.mjs
```

O [leitor](../scripts/session-stats/audit.ts) percorre os JSONL da pasta e subpastas.
Sem `--session-dir`, usa `CIEL_CODING_AGENT_SESSION_DIR` ou a pasta de sessões do perfil.
Sem `--branch`, segue os pais da última entrada de cada arquivo. Isso difere das métricas
que agregam todos os ramos. Uma linha JSON incompleta é ignorada. Os comandos não
reescrevem sessões, não criam outro índice e não enviam conversas a um modelo.
Os [analisadores](../scripts/session-stats/) recebem o ramo em memória por um pipe local.

| `npm run` | Resultado |
| --- | --- |
| `stats:audit` | Uso registrado pelo modelo, custo, pico de contexto, compactações, falhas e uso delegado separado. |
| `stats:tools` | Chamadas e erros por ferramenta. `argToks` e `resultToks` estimam um token por quatro caracteres de texto. `residency` soma o tamanho dos resultados por pedido posterior até a compactação, não o custo faturado. |
| `stats:edits` | Tentativas, falhas e pequenas correções identificadas pelo diff. |
| `stats:reads` | Linhas entregues, distintas e repetidas no turno. Uma escrita ou edição bem-sucedida inicia nova contagem para o arquivo. Mudanças externas não são detectadas. |
| `stats:search` | Até 30 chamadas seguintes no turno: leitura ou edição, paginação, nova busca ou nenhuma dessas ações. Uma busca sem leitura pode ter resolvido a pergunta. A extração de caminhos de comandos Bash é aproximada. |
| `stats:bash` | Frequência de utilitários, opções sem valores e operadores. Não executa os comandos. |
| `stats:optimize-read` | Simulações para diferentes limites em linhas, com teto em bytes, cobertura observada e 200 tokens estimados por chamada. Não altera os limites do Ciel. |
| `stats:plot` | Gráfico de chamadas concluídas por dia UTC e ferramenta no terminal. |

`npm run stats:prompts -- --tools read,edit --json` [mede](../scripts/tool-prompt-usage.ts)
o prompt do sistema, as descrições e os schemas enviados ao provedor de teste local,
sem extensões e em perfil temporário. São estimativas, não a tokenização do provedor real.
`npm run bench:edit -- --format json` executa o [benchmark](../scripts/edit-bench/)
com respostas programadas e casos diretos de edição; aceita também `table`, `md` e `csv`.
Ele verifica a aplicação e a rejeição das edições, não a qualidade de um modelo comercial.

Depois de `npm run build:native`, `npm run scan:cleanup -- --pkg=agent,tui --top=5` executa o [scanner](../scripts/cleanup-scan.ts). Ele chama [`bin/ciel-map inventory`](../go/cmd/ciel-map/main.go) para obter o corpus TypeScript sem gravar um índice.
Use `--pkg=all` para todos os pacotes e `--json` para dados estruturados. Os resultados
são candidatos para inspeção, não autorização para apagar código. As adaptações acima
preservam o [aviso de licença MIT](../scripts/session-stats/LICENSE).

## Cobertura e resultados

```sh
npm run coverage
go tool cover -func=coverage/go.out
go tool cover -html=coverage/go.out
```

`coverage/go.out` mede as instruções executadas pelos testes Go. Cada diretório
`coverage/cli.*` contém uma execução isolada do binário instrumentado pelo
teste de integração. As medições se sobrepõem e não devem ser somadas.

Em **17/12/2026**, após a [revisão dos prompts](../plan/ciel-prompts-fase-7.md),
passaram `make ciel-offline`, `make verify-cli` (100 testes de integração),
`node scripts/ciel-smoke.mjs`, as 14 investigações offline e `make test-web`
(24 testes de contrato, 50 da interface e integração HTTP/RPC).

Na base reduzida, antes da revisão dos prompts, passaram:

- `make ciel` (1.707 modelos com ferramentas), `make ciel-offline`,
  `npm run build:offline` e `make verify-cli` sem instalar `web/`. Go com
  `-race`, Rust 4 + 91, Env 59/59, comparação tripla e integração 98/98.
- `./test.sh`: 618 arquivos Vitest aprovados, 35 ignorados; 15.189 testes
  aprovados, 9 falhas esperadas e 961 ignorados. TUI aprovada e 34 testes
  de scripts; após ampliar o avaliador, 35/35 em execução separada.
- `node scripts/ciel-smoke.mjs`, retomada via RPC, `/digest` comparado com
  a sessão e `/export` no `tmux` com a resposta conferida no HTML decodificado.
- Laboratório CodeMode/MCP: seis cenários disponíveis, duas repetições de
  `github-release` com modelo local corretas. `npm run test:mcp-conformance`
  não apresentou regressões contra a [referência com falhas conhecidas](../packages/coding-agent/test/mcp-conformance/README.md#known-failures).
- Em separado, `make test-web`: 24 testes do contrato, 50 do React e
  integração SSE, aprovações, cancelamento e ida e volta ao terminal.

Antes do corte, em **17/12/2026**, no roteiro híbrido, passaram `make check`, Go com
`-race -count=1` em `go/internal/...` e `go/cmd/...`, `make test-contract` (86
testes e comparação de leitura), `make test-integration` (98 testes e
conversa local), `node scripts/ciel-smoke.mjs` e 59 testes de terminal e
rodapé. Os sete casos de delegação passaram com os dois executores.

Na verificação anterior, após as fases 8 e 9 e as melhorias da CLI, passou
`RUSTUP_TOOLCHAIN=stable make verify` em Linux: Go com `-race`, 90 testes
Rust, 86 de conformidade do executor, 67 de integração da sessão, 24 do
contrato web e 50 do cliente React. Os testes do terminal interativo são
executados separadamente pelo comando acima.

Referência local de **16/12/2026**, em Linux, após as fases 1 a 7:

| Verificação | Resultado |
| --- | ---: |
| Go com `-race` e integração da CLI | Aprovados |
| Testes Rust | 90/90 |
| Quatro suítes TypeScript do executor | 86/86 |
| Sessão com executor nativo, governança, modos, prompts e Qwen | 63/63 |
| Catálogo e pedidos Qwen de `packages/ai` (suíte separada) | 133/133 |
| Casos de leitura de texto comparados | 9/9 |
| Cobertura dos testes Go, total | 78,8% |
| Cobertura de `internal/history` | 81,5% |
| Cobertura de `internal/memory` | 89,7% |
| Cobertura de `internal/metrics` | 90,1% |
| Cobertura de `internal/storage` | 81,8% |
| Cobertura de `internal/executor` | 91,9% |
| Cobertura de `internal/policy` | 84,6% |
| Cobertura de `internal/approval` | 100% |
| Cobertura de `internal/rpc` nos testes Go | 78,3% |
| Cobertura de `cmd/ciel` na integração | 74,0% |

Antes de substituir uma implementação, reproduza sucesso, falha e cancelamento
nas duas versões. Compare os eventos, os efeitos no disco, a sessão e as
chamadas ao modelo. Registre diferenças intencionais nos [contratos](../contracts/README.md)
e casos pendentes no [roadmap](roteiro.md).
