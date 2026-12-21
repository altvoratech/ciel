# Do pedido à estabilização

O Pi fornece o ciclo do agente, provedores, API de extensões e componentes do terminal. O Ciel mantém esse runtime no checkout: não instala uma segunda camada de agente sobre ele. A [sessão](../../packages/coding-agent/src/core/agent-session.ts) coordena os clientes, não o editor da TUI.

1. O [SDK](../../packages/coding-agent/src/core/sdk.ts) monta serviços e seleção inicial. Registrada não significa selecionada; uma ferramenta selecionada pode ficar oculta ou indisponível no modo atual. Compare `getActiveToolNames()`, `getCallableToolNames()` e as declarações da requisição.
2. `prompt()` reconhece comandos locais antes do enfileiramento. Uma mensagem normal passa pelos manipuladores de entrada, preparação de contexto, autenticação e `_startRun`. O agente pode fazer várias inferências intercaladas com ferramentas.
3. O Ciel compõe as instruções de modo, perfil e Guardian no contexto do pedido. Confira o [perfil efetivo](../perfis-de-modelo.md), não apenas o texto de uma resposta antiga.
4. `turn_end` não encerra o pedido. Mesmo após `agent_end` pode haver retry, recuperação de contexto, revisão de plano ou continuação. `_emitAgentSettled` tenta aplicar o modo pendente antes dos observadores de `agent_settled`; recarga solicitada e ações adiadas vêm depois. Bash independente, inventário, compactação e recarga também podem impedir a aplicação até terminarem.

Exemplo: solicitar Análise durante uma delegação não retira ferramentas do filho nem muda a resposta final do pai. Para interromper, use Esc. A próxima inferência de um novo pedido deve refletir o modo efetivado. Confira [transições](../../packages/coding-agent/test/suite/mode-transition.test.ts) e [delegação](../../packages/coding-agent/test/suite/native-subagent.test.ts).
