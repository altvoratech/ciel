# Testes do Ciel

O caminho mais curto para testar uma conversa completa é `make test-integration`.
Ele compila os binários Go e Rust, abre a CLI TypeScript e usa um modelo simulado
em `127.0.0.1`. As ferramentas leem e escrevem arquivos reais em um diretório
temporário. O teste cria suas próprias credenciais e não consome tokens.

## Preparar o checkout

Execute os comandos na raiz. Use Go 1.27.5+, Node.js 22.19+, Git, npm, GNU Make e
um shell POSIX. As gramáticas do mapa exigem CGO e compilador C.
Para o executor, instale Cargo e a [versão de Rust fixada no projeto](packages/env/daemon/rust-toolchain.toml).
Para comparar as buscas, disponibilize `rg` e `fd` (ou `fdfind`) no `PATH`.

```sh
npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm run build
make verify
```

A primeira instalação, a obtenção dos catálogos e a compilação do daemon podem
precisar de rede. Após mudar TypeScript, rode `npm run build:offline` para
atualizar `dist/` com os dados locais. `make build` recompila apenas Go.

## Mapa do projeto

Após `make build-executor`, rode `go test -race -cover ./internal/projectmap ./cmd/ciel-map`.
Os testes comparam o grafo incremental com uma varredura limpa após edições,
movimentações, exclusões e alterações de aliases, manifestos e arquivos gerados.
Cobrem também concorrência, rollback, cancelamento e perda do daemon.
`make test-integration` exercita a ferramenta pelo provedor simulado nos três modos.

Ensaio local Linux no Ciel, sem provedor: com 9.356 arquivos, a primeira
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

## Escolher a suíte

| Comando | Quando usar |
| --- | --- |
| `make test-go` | CLI, configuração, histórico, memória, métricas, governança, aprovações, RPC, executor e servidor local. |
| `make test-race` | Mudanças em concorrência, cancelamento ou encerramento de processos Go. |
| `make test-integration` | Conversa, ferramentas, aprovações, seleção de modelo e retomada entre Go e TypeScript. |
| `make test-web` | Build React, tipos, replay SSE, componentes e integração HTTP/RPC com o terminal. |
| `make test-rust` | Testes do daemon via `cargo test --locked`. |
| `make test-contract` | Compilação do daemon, comparação de `read` e quatro suítes de `packages/env`. |
| `make test` | Go, Rust, contratos e integração. |
| `make check` | Formatação Go, `go vet` e `npm run check`. |
| `make verify` | `check`, `test-race`, `test-rust`, `test-contract`, `test-integration` e `test-web`. |
| `make coverage` | Cobertura dos testes Go, da CLI e do servidor instrumentados, em relatórios separados. |

`make verify` cobre a migração do Ciel. A suíte mais ampla de `packages/*`
usa `./test.sh` e precisa de `rg` e `fd` no `PATH`. Consulte as
[regras de testes](AGENTS.md) para os aplicativos e as suítes herdadas.

## O que deve acontecer

### CLI e sessão

O [teste de integração](scripts/ciel-smoke.mjs) cria dois perfis temporários,
com credenciais distintas. O provedor deve receber a chave fictícia do Ciel.
O teste verifica o canal de atualização e executa a seguinte sequência:

1. A CLI TypeScript escreve e lê `sample.txt`, recebe `smoke-ok` e salva a sessão.
2. `-p` seleciona Plan, retoma o ramo e recebe do provedor uma tentativa de
   escrita não declarada. A operação falha e o arquivo não aparece. A CLI Go
   recupera o mesmo ID, arquivo e número de mensagens com `state --continue`,
   confirma Plan e volta a Build sem consultar o modelo.
3. `ciel prompt` envia dois turnos. O provedor recebe o primeiro no contexto
   do segundo. Uma conversa com `--no-session` começa sem esse histórico.
4. `--json` entrega eventos até `agent_settled`, sem respostas internas do RPC.
   Em Unix, `SIGINT` interrompe uma resposta pendente, retorna código 130
   e impede o envio da mensagem seguinte. A conversa salva pode ser reaberta.
5. Uma chamada com `--model` e `-p` passa pela entrada Go e chega ao modelo
   alternativo da CLI TypeScript.

Para verificar a CLI TypeScript com o avaliador Go, rode `make build` seguido
de `node scripts/ciel-smoke.mjs`. A suíte de ferramentas requer `ciel-policy`
mesmo quando a entrada principal é Node.
Para testar o lançador direto do código-fonte em um perfil temporário:

```sh
./test.sh ./scripts/ciel-dev.sh --offline --no-extensions --version
```

### Terminal interativo

Para verificar a apresentação sem chamar um provedor, a partir da raiz:

```sh
cd packages/coding-agent
../../test.sh node ../../node_modules/vitest/dist/cli.js --run \
  test/tool-execution-component.test.ts test/footer-width.test.ts
```

Os testes simulam argumentos parciais, erro de comando, leitura limitada,
paginação do mapa e retomada sem o processo do mapa. O rodapé deve separar
o custo acumulado da sessão do pedido atual, inclusive ao trocar de ramo.

Validação manual em Linux com `tmux`, perfil temporário e provedor local:
`overview`, `impact` de `lib.ts`, leitura parcial de `main.ts`, um comando
Bash e leitura de um arquivo ausente. `impact` encontrou `main.ts`. O rodapé
mostrou cinco chamadas e um erro. **Ctrl+O** revelou os detalhes e
`ciel --continue` restaurou os resultados e as durações sem repetir as chamadas.

### Governança e aprovações

```sh
make build
go test -race -cover ./internal/policy ./internal/approval ./cmd/ciel-policy
cd packages/coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-governance.test.ts
```

Os [casos de conformidade](internal/policy/policy_test.go) usam índices Git
temporários, hooks, scripts npm e links simbólicos. Reproduzem os cenários
de Bash e arquivos do `ciel-pi`. Os [testes de aprovação](internal/approval/gate_test.go)
disputam uma mesma autorização entre respostas concorrentes e mudam o destino
de um link durante a espera.

Na [sessão real com modelo simulado](packages/coding-agent/test/suite/agent-session-governance.test.ts),
os testes verificam os bytes em disco após cancelamento, recusa e troca de ramo.
Também exercitam MCP direto e pelo CodeMode, ausência do binário e resposta
com ID incorreto. O teste de integração da CLI usa `--no-extensions`: recusa
a edição de um arquivo gerado sem interface, abre o RPC, envia uma resposta
duplicada, reinicia o processo, reabre a recusa e cancela a revisão. Só a
última tentativa, aprovada explicitamente, pode criar o arquivo.

### Modos e modelos

Os [testes de modos](packages/coding-agent/test/suite/agent-session-modes.test.ts)
comparam as declarações recebidas pelo modelo simulado com as operações
realmente executadas. Cobrem ferramentas substituídas, chamadas aninhadas,
recarga, compactação, retomada, troca de ramo e falha de gravação da escolha.
Conferem que Análise e Plan declaram `ls`, `find` e `grep` e que a volta a
Build, inclusive após retomar a sessão, desativa só as ferramentas que o modo
ativou.
Também verificam o prompt personalizado, a mudança de família e a busca
de skills sem expor itens desabilitados.

A [suíte Qwen](packages/coding-agent/test/qwen-levels.test.ts) captura os
parâmetros em `onPayload` e interrompe o envio antes da rede. Verifica os
quatro provedores, a sobreposição do catálogo local e `CIEL_QWEN=0`. Isso
valida o pedido produzido pelo runtime, não a resposta do serviço remoto.

### Histórico, memória e métricas

```sh
go test -race -cover ./internal/{history,metrics,memory,storage} ./cmd/ciel
```

Os [testes do índice](internal/history/index_test.go) apagam o banco temporário
e comparam a reconstrução com a árvore original, incluindo ramos, edição de
contexto e compactação. Também interrompem uma linha maior que 64 KiB e
disputam a atualização em conexões independentes. Para provocar `SQLITE_FULL`,
o teste limita `max_page_count` ao tamanho atual do banco. O índice anterior
precisa permanecer legível e a consulta deve recuperar as 500 entradas depois
de levantar o limite.

Os [testes de métricas](internal/metrics/events_test.go) usam marcadores em
mensagens, nomes de extensões, erros, identificadores e argumentos. Conferimos
a ausência desses dados no relatório e no arquivo SQLite de histórico. Os
[testes de memória](internal/memory/memory_test.go) verificam isolamento entre
perfis e caminhos com a mesma codificação de pasta, persistência, permissões
e escritas concorrentes.

A integração compara IDs, pais, chamadas e resultados do índice com o JSONL
gravado pelo runtime. O provedor local recebe a nota somente com `--memory`.
A nota sobrevive à reconstrução e uma nota ausente impede o envio.

### Concorrência e falhas

Os [testes do executor](internal/executor/client_test.go) intercalam chamadas,
derrubam o daemon entre escrita e confirmação e simulam versões incompatíveis.
O relógio virtual de `testing/synctest` verifica o prazo de 30 s de silêncio
e o bloqueio da entrada sem esperar esses prazos em tempo real.

Os [testes RPC](internal/rpc/client_test.go) usam subprocessos controlados
para inverter respostas, antecipar `agent_settled`, simular novas tentativas,
interromper um registro JSONL e travar o processo. Um cancelamento confirmado
permite reutilizar o cliente. Sem confirmação, a conexão deve ser descartada.
O [contrato de estado](testdata/rpc/state.jsonl) também verifica a omissão de
cabeçalhos privados.

Para reproduzir os casos críticos sem cache de testes:

```sh
go test -race -count=1 -timeout 30s -v ./internal/rpc \
  -run 'Test(CancelAndReuse|UnconfirmedAbortStopsSession|LostProcess|IndependentSessions)$'
```

O [servidor](internal/server/http_test.go) é testado com `httptest`. O
[teste do comando](cmd/ciel-server/main_test.go) abre uma porta temporária,
faz uma requisição local e solicita o encerramento pelo contexto Go.

O [smoke web](web/smoke.mjs) usa um perfil temporário e um provedor local.
Exercita web → terminal → web, descoberta de uma sessão criada no terminal,
modelo por conversa, troca de modo, projetos, perda do JSONL, HTTP 401 e
recuperação após 503. Confere efeitos no disco, ordem das aprovações,
replay de decisão, observador, desconexão e shutdown com um pedido aberto.
Os [testes Go](internal/server/web_test.go) isolam expiração, disputa de
32 decisões, falta de interface e normalização da compactação. O cliente
reproduz as [17 capturas SSE](web/contract/fixtures) nos três canais.

### Leitura e executor Rust

O [teste de leitura](scripts/ciel-read-contract.mjs) compara Node, o adaptador
de referência e a ponte Go/Rust em nove arquivos de texto, incluindo BOM,
CRLF, UTF-8 inválido, caractere dividido entre blocos e arquivo de 8 MiB.
Também compara uma imagem, três erros e o cancelamento durante a leitura.

```sh
make build-executor
CIEL_EXECUTOR=rust node scripts/ciel-read-contract.mjs --bench
```

Em Linux, a mediana de nove leituras de 8 MiB após aquecimento foi de
6,6 ms com Node e 24,5 ms via Go/Rust. A variação de memória residente (RSS)
do Node foi de +0,9 e +6,4 MiB, respectivamente. É uma amostra local com o
daemon de desenvolvimento, não uma medição de pico ou do conjunto de processos.

Os [testes de sessão](packages/coding-agent/test/suite/agent-session-executor.test.ts)
comparam buscas, listagens, diffs e bytes gravados, exercitam timeout,
cancelamento e reconexão, e verificam o inventário Git. O teste de sudo
simula a execução privilegiada. Em Linux, um executável simulado confirma os
argumentos de PowerShell. A execução real requer Windows. A integração da CLI
confere que `-p` e `ciel prompt` mostram o mesmo inventário sem chamar o modelo.

## Cobertura e resultados

```sh
make coverage
go tool cover -func=coverage/go.out
go tool cover -html=coverage/go.out
```

`coverage/go.out` mede as instruções executadas pelos testes Go. Cada diretório
`coverage/cli.*` contém uma execução isolada do binário instrumentado pelo
teste de integração. As medições se sobrepõem e não devem ser somadas.

Em **17/12/2026**, após as fases 8 e 9 e as melhorias da CLI, passou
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
chamadas ao modelo. Registre diferenças intencionais nos [contratos](contracts/README.md)
e casos pendentes no [roadmap](TODO.md).
