# Sessões e persistência

O [SessionManager](../../packages/coding-agent/src/core/session/session-manager.ts) grava entradas com ID e referência ao pai sob controle de AgentSession. A ordem física é a de gravação; o caminho de uma folha aos ancestrais define o ramo. A [troca de sessão](../../packages/coding-agent/src/core/session/agent-session-runtime.ts) encerra o trabalho anterior antes da substituição. O índice Go é uma projeção para consulta, não um segundo gravador da conversa.

| Pergunta | Fonte correta | Limite |
|---|---|---|
| O que o agente pode usar? | Contexto projetado do ramo, instruções e ferramentas do pedido | Nem tudo no arquivo chega ao provedor. |
| O que foi registrado? | JSONL original e árvore de entradas | A última entrada pode não ser a seleção da TUI. |
| Qual estado retomar? | Entradas ancestrais de modo, escolhas de ferramentas, tarefas e decisões | Intenção de modo não é persistida; concessões exigem registro privado. |
| Quanto custou? | Índice Go, métricas e trace | Especificar sessão inteira ou ramo. Custo ausente não é zero. |
| O que foi enviado? | Captura de payload quando habilitada | Não deduzir bytes do prompt pelo HTML. |

`ciel history --rebuild` relê as sessões; não restaura permissões revogadas. Notas de projeto são distintas de mensagens e exigem inclusão explícita. Para cópias e navegação, consulte o [guia](../uso.md) e o [formato do Pi](../../packages/coding-agent/docs/session-format.md).
