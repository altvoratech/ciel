# Testes do Ciel

O caminho mais curto para testar uma conversa completa é `make test-integration`.
Ele compila os binários Go e Rust, abre a CLI TypeScript e usa um modelo simulado
em `127.0.0.1`. As ferramentas leem e escrevem arquivos reais em um diretório
temporário. O teste cria suas próprias credenciais e não consome tokens.

## Preparar o checkout

Execute os comandos na raiz. Use Go 1.27.5+, Node.js 22.19+, Git, npm, GNU Make e
um shell POSIX. As gramáticas do mapa exigem CGO e compilador C.
Para o visualizador Bash e o executor, instale Cargo e a [versão de Rust fixada no projeto](packages/env/daemon/rust-toolchain.toml).
Para comparar as buscas, disponibilize `rg` e `fd` (ou `fdfind`) no `PATH`.

```sh
npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm run build
make verify
```

A primeira instalação, a obtenção dos catálogos e a compilação do daemon podem
precisar de rede. Após mudar TypeScript, rode `npm run build:offline` para
atualizar `dist/` com os dados locais. `make build` compila os binários Go e
o visualizador Bash em Rust. `make build-executor` inclui também o daemon.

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

### Investigação em Build

No checkout de 17/12/2026, `internal/session` continha apenas `state.go`.
O [teste de regressão](packages/coding-agent/test/suite/agent-session-modes.test.ts)
cria também `doc.go` em um diretório temporário. Com `limit: 1`, a primeira
página de `files` traz só `doc.go`. A segunda usa `offset: nextOffset` e
encontra `state.go`. `find`, `grep` e `read` confirmam a definição de `State`.

No checkout real, sem provedor, `files` com índice frio levou 5,42 s para
9.437 arquivos. `symbols` e `impact` levaram 501 e 348 ms. Com o caminho
conhecido, `find` levou 15 ms e as duas buscas `grep` levaram 12 ms cada.
Ambos os caminhos localizaram `State` e seus consumidores `internal/rpc/state.go`
e `internal/server/chats.go`. A leitura direta confirmou os campos `sessionId`
e `messageCount`. Os tempos são de chamadas individuais, com caches distintos.

Para comparar respostas reais, use a mesma revisão, provedor, modelo, esforço
e perfil temporário configurado para o teste. Em Build, comece uma sessão
nova por execução e alterne a ordem dos dois grupos. Exemplo em Bash, com
`MODELO` definido como `provedor/id` e `CIEL_CODING_AGENT_DIR` no perfil de teste:

```sh
pedido='Que estado de sessão os clientes Go recebem, onde é definido e quem o consome? Cite arquivos e linhas.'
for ferramentas in read,ciel_map read,ls,find,grep; do
  time CIEL_EXECUTOR=rust ciel --no-extensions --model "$MODELO" --thinking xhigh --tools "$ferramentas" -p "$pedido"
  ciel metrics
done
```

Registre a resposta, evidências faltantes, tempo total, `modelMs`, `tools`,
`errors`, `usage.cacheRead`, `usage.cacheWrite` e `usage.cost.total`. Separe
as execuções com índice frio das demais. Custo ou cache não informado pelo
provedor pode aparecer como zero. A simulação local não mede escolha do modelo.

## Escolher a suíte

| Comando | Quando usar |
| --- | --- |
| `make test-go` | CLI, configuração, histórico, memória, métricas, governança, aprovações, RPC, executor e servidor local. |
| `make test-race` | Mudanças em concorrência, cancelamento ou encerramento de processos Go. |
| `make test-integration` | Conversa, ferramentas, aprovações, seleção de modelo e retomada entre Go e TypeScript. |
| `make test-web` | Build React, tipos, replay SSE, componentes e integração HTTP/RPC com o terminal. |
| `make test-rust` | Testes do visualizador Bash e do daemon via `cargo test --locked`. |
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

Em Linux com Bash 5+, `make test-integration` também executa os
[testes de visualização do Bash](packages/coding-agent/test/bash-view.test.ts).
Eles comparam Node e Rust com escrita única, `pipefail`, `errexit`, comandos
pulados, prefixos, expansão do original e execução sem o visualizador.

Validação manual em Linux com `tmux`, perfil temporário e provedor local:
`overview`, `impact` de `lib.ts`, leitura parcial de `main.ts`, um comando
Bash e leitura de um arquivo ausente. `impact` encontrou `main.ts`. O rodapé
mostrou cinco chamadas e um erro. **Ctrl+O** revelou os detalhes e
`ciel --continue` restaurou os resultados e as durações sem repetir as chamadas.

Com o provedor local, `tasklist` mostrou “Tarefas: 1/2” e a etapa em andamento.
Em `ask_question`, a opção “Escrever outra resposta” enviou “Markdown” ao
provedor. `/ciel tarefas` mostrou as duas etapas sem nova chamada e `--continue`
restaurou a etapa em andamento. `ciel metrics` registrou duas ferramentas e
nenhuma aprovação. Os testes de modos cobrem também Esc (sem resposta),
cancelamento da execução, RPC sem interface, troca de ramo e compactação.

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

`go test ./internal/policy -run TestInvestigation` passa os 20 comandos da
investigação original a `Evaluate` como texto. No cenário sem índice Git,
o resultado passou de 16 permissões, 3 pedidos de aprovação e 1 revisão para
2 permissões, 17 pedidos e 1 revisão. Os dois casos permitidos são remover um
arquivo local não versionado e movê-lo para a área temporária. Há controles
adicionais de leitura e de comandos Git. Os padrões para programas de
interpretadores são heurísticos; a política não executa nem interpreta esses programas.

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
de referência e a ponte Go/Rust em 15 casos de texto, incluindo BOM,
CRLF, UTF-8 inválido, caractere dividido entre blocos e arquivo de 8 MiB.
Também compara uma imagem, três erros, cancelamento de stream e de `readText`
e reutilização do executor.

```sh
make build-executor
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

Os [testes de sessão](packages/coding-agent/test/suite/agent-session-executor.test.ts)
comparam buscas, listagens, diffs e bytes gravados, exercitam timeout,
cancelamento e reconexão, e verificam o inventário Git. O teste de sudo
simula a execução privilegiada. Em Linux, um executável simulado confirma os
argumentos de PowerShell. A execução real requer Windows. A integração da CLI
confere que `-p` e `ciel prompt` mostram o mesmo inventário sem chamar o modelo.

Para testar autenticação real no Linux com Docker, após o build do TypeScript
e `make build-executor`, rode `sh scripts/ciel-askpass.sh`. A construção da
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
