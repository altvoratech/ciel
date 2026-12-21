# Do pedido à estabilização

O Pi fornece o ciclo do agente, provedores, API de extensões e componentes do terminal. O Ciel mantém esse runtime no checkout: não instala uma segunda camada de agente sobre ele. A [sessão](../../packages/coding-agent/src/core/agent-session.ts) coordena os clientes, não o editor da TUI.

1. O [SDK](../../packages/coding-agent/src/core/sdk.ts) monta serviços e seleção inicial. Registrada não significa selecionada; uma ferramenta selecionada pode ficar oculta ou indisponível no modo atual. Compare `getActiveToolNames()`, `getCallableToolNames()` e as declarações da requisição.
2. `prompt()` reconhece comandos locais antes do enfileiramento. Uma mensagem normal passa pelos manipuladores de entrada, preparação de contexto, autenticação e `_startRun`. O agente pode fazer várias inferências intercaladas com ferramentas.
3. O Ciel compõe as instruções de modo, perfil e Guardian no contexto do pedido. Confira o [perfil efetivo](../perfis-de-modelo.md), não apenas o texto de uma resposta antiga.
4. `turn_end` não encerra o pedido. Mesmo após `agent_end` pode haver retry, recuperação de contexto, revisão de plano ou continuação. `_emitAgentSettled` tenta aplicar o modo pendente antes dos observadores de `agent_settled`; recarga solicitada e ações adiadas vêm depois. Bash independente, inventário, compactação e recarga também podem impedir a aplicação até terminarem.

Exemplo: solicitar Análise durante uma delegação não retira ferramentas do filho nem muda a resposta final do pai. Para interromper, use Esc. A próxima inferência de um novo pedido deve refletir o modo efetivado. Confira [transições](../../packages/coding-agent/test/suite/mode-transition.test.ts) e [delegação](../../packages/coding-agent/test/suite/native-subagent.test.ts).

## Pacotes herdados

A dependência do Pi é código do repositório, não do npm: os nomes `@earendil-works/*` resolvem para `packages/`. Todos os nove pacotes são necessários. A [ADR-001](../decisoes/001-pi-como-base.md) registra a escolha; a [sincronização](../ciel.md#sincronizar-com-o-pi) explica como trazer correções.

| Pacote | Papel | Usado por |
| --- | --- | --- |
| [`pi-coding-agent`](../../packages/coding-agent/README.md) | CLI, `AgentSession`, ferramentas e extensões | Entrada do Ciel |
| [`pi-agent-core`](../../packages/agent/README.md) | Ciclo do agente | `pi-coding-agent` |
| [`pi-ai`](../../packages/ai/README.md) | Provedores e catálogo de modelos | `pi-agent-core`, `pi-coding-agent` |
| [`pi-tui`](../../packages/tui/README.md) | Componentes do terminal | `pi-coding-agent` |
| [`pi-schema`](../../packages/schema/README.md) | Validação de JSON Schema | `pi-ai`, `pi-agent-core`, `pi-mcp`, `pi-coding-agent` |
| [`pi-telemetry`](../../packages/telemetry/README.md) | Contratos e renderização de telemetria | `pi-ai`, `pi-coding-agent` |
| [`pi-mcp`](../../packages/mcp/README.md) | Cliente MCP | `pi-agent-core`, `pi-coding-agent` |
| [`pi-codemode`](../../packages/codemode/README.md) | JavaScript isolado para compor ferramentas | `pi-agent-core`, `pi-coding-agent` |
| [`pi-env`](../../packages/env/README.md) | Daemon Rust | `ciel-map` e `ciel-executor`, em Go; o runtime TypeScript não o importa |

O Ciel não lê a pasta `.pi/` de um projeto. Prompts e skills deste repositório ficam em `.ciel/`.
