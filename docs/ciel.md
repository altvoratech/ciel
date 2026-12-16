# Arquitetura e evolução do Ciel

O Ciel parte do Pi 1.10.0, revisão `026b82d03`. O número apresentado pela CLI
ainda acompanha a versão dos pacotes internos. A distribuição atual é o
checkout compilado. Os instaladores e pacotes publicados pelo Pi instalam o Pi.

## Caminho de execução

`cmd/ciel` é a entrada principal. Sem argumentos ou com opções como `--model`,
o binário Go inicia a CLI indicada por `bin.ciel` no manifesto do checkout,
com o mesmo terminal, ambiente e diretório. `state` e `prompt` usam o cliente
RPC em Go. `--help` e `--version` são tratados pelo próprio binário.

Na interface TypeScript, `packages/coding-agent/src/cli.ts` chama `main.ts`.
`config.ts` lê `piConfig` do manifesto e resolve caminhos no momento do uso,
inclusive depois de `--agent-dir`. `ModelRuntime` registra provedores e resolve
credenciais. `AgentSession` reúne ferramentas, mensagens, eventos e persistência
para o terminal, o modo de impressão e o RPC.

Os pacotes `packages/ai`, `packages/agent` e `packages/tui` são compilados
localmente. Os nomes `@earendil-works/*` evitam alterar o grafo de imports
durante a migração. O nome npm interno também é o de um pacote publicado pelo
Pi. Por isso, o Ciel bloqueia a atualização automática via npm desse pacote.

O canal de versões é opcional. `CIEL_VERSION_URL` aponta para um manifesto
confiável com `version` e, opcionalmente, `packageName` e `note`.
`CIEL_SKIP_VERSION_CHECK=1` desativa consultas automáticas. Para executar uma
atualização personalizada, configure também `CIEL_SELF_UPDATE_COMMAND` ou
`selfUpdateCommand` no perfil global. O catálogo remoto de modelos e o
visualizador de `/share` ainda usam serviços do Pi por padrão; são distintos
do canal de distribuição do executável.

## Migração nativa

Go é o destino da CLI, do ciclo do agente, das políticas e do gerenciamento de
sessões. Rust executará operações de baixo nível. Hoje a CLI Go experimental
consulta o estado e conduz turnos no runtime TS. O servidor Go oferece uma rota de saúde.
O [TODO](../TODO.md) registra o progresso e os critérios de cada fase.

```text
Hoje:
  ciel (Go) [--model …] ──> terminal TS ──> sessão TS ──> histórico JSONL
  ciel (Go) state/prompt ── RPC JSONL ──> sessão TS ──> histórico JSONL
                                          └── JSONL ──> ciel-policy (Go)
  ciel-server (Go) ──> GET /healthz

Destino:
  CLI/TUI Go ────────────────┐
  React ── HTTP/SSE ──> Go ──┴─> núcleo Go ──> políticas e aprovações
                                    ├──> executor Rust (protocolo binário)
                                    ├──> histórico JSONL e índices SQLite
                                    └──> provedores e integrações JS opcionais
```

O servidor HTTP é opcional. O [cliente Go](../internal/rpc/client.go) inicia
um processo Node por sessão ativa. Comandos podem receber respostas fora de
ordem. Como os eventos do agente não têm ID de comando, o cliente mantém
apenas um prompt ativo por sessão e libera o próximo após `agent_settled`
ou a confirmação de que o runtime tratou o pedido sem iniciar um turno.

`AgentSession` continua escrevendo as sessões. Na primeira chamada de ferramenta,
inicia `.artifacts/ciel-policy` por canais privados, sem depender de um processo
Go pai ou do servidor HTTP. O mesmo [adaptador](../packages/coding-agent/src/core/governance.ts)
atende terminal, impressão e RPC. O Go inspeciona o alvo, consulta as recusas do
ramo e consome a resposta uma única vez. O TypeScript mantém a fila de diálogos,
interrompe esperas e grava a decisão na árvore JSONL. Mudar de ramo descarta o
avaliador e as respostas pendentes.

Na migração do executor, se ele perder a conexão após uma escrita,
o cliente informa resultado desconhecido em vez de repetir a operação.

O [daemon Rust](../packages/env/README.md) já atende ao Durable. A primeira
comparação com a ferramenta `read` da CLI roda em um [teste de contrato](../scripts/ciel-read-contract.mjs).
O caminho de produção ainda usa Node.js. Consulte os [contratos](../contracts/README.md)
e as [instruções de teste](../TESTING.md).

Trad, Project Map e Ciel Export servem de referência para testes, filas,
indexação e privacidade. Assim como `ciel-pi` e `ciel-omp`, são projetos
externos e não participam do build ou da execução.

## Sincronizar com o Pi

`origin` aponta para `altvoratech/ciel`. Em um clone novo, configure uma vez
`git remote add upstream https://github.com/earendil-works/pi.git`.
Com o trabalho local já salvo, integre em um branch dedicado:

```sh
git fetch upstream
git switch -c sync/pi
git log --oneline HEAD..upstream/main
git merge --no-commit upstream/main
```

Revise mudanças em `piConfig`, `bin`, perfis, OAuth, atualizações e ordem dos
eventos. Confira os dois lockfiles após mudanças no manifesto. Execute
`npm ci --ignore-scripts`, `npm run build`, `make build`, `npm run check`,
`node scripts/ciel-smoke.mjs` e os testes das áreas afetadas. Integre o
resultado revisado em `origin/main` mantendo o histórico do Pi.
