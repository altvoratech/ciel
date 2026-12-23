# Protocolos e donos dos dados

| Fluxo | Fronteira | Autoridade |
|---|---|---|
| [CLI Go](../../go/cmd/ciel/main.go) → terminal ou impressão | Processo Node e argumentos | TypeScript controla o pedido e a sessão. |
| CLI `state` ou `prompt` → [cliente Go](../../go/internal/rpc/client.go) → Node | RPC JSONL, respostas correlacionadas por ID e eventos | O runtime confirma o aceite e anuncia a estabilização. |
| Sessão → `ciel-policy` | JSONL privado por processo | Go avalia; a sessão apresenta o diálogo e grava o evento. |
| Sessão → `ciel-readers` | Manifesto na criação da sessão persistente com `CIEL_GO_READERS=1` e invocação do binário local | Go consulta o índice; o modelo recebe o resultado da ferramenta. |
| Sessão → `ciel-map` ou [ciel-executor](../../go/cmd/ciel-executor/main.go) → pi-env | Ponte Go e daemon Rust | Inventário e operações nativas; a atualização de tarefas em Go dispensa o daemon. |
| Sessão → `ciel-bash-view` | JSON pela entrada padrão | Rust produz a visão resumida, não executa o comando. |
| Webchat → servidor Go → RPC | HTTP/SSE local opcional | Cliente pausado, não requisito do terminal. Não expor como serviço autenticado. |

Exemplo: `request_ciel_mode` pode retornar `cielMode: build` e `pendingCielMode: plan`. Não iniciar outro turno para esperar a troca. Observe o pedido em curso e consulte `get_state` após o término das operações concorrentes. `handled` de um comando local não promete novo evento de estabilização.

As interfaces privadas não constituem uma ABI N-API nem o protocolo Host Tools do OMP. Consulte [contratos](../../contracts/README.md) e [RPC](../../packages/coding-agent/docs/rpc-commands.md#request_ciel_mode) antes de implementar um cliente.
