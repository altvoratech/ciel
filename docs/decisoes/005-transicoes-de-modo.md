# ADR-005 — Aplicar o modo na estabilização

**Estado:** Adotada. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

Uma rejeição de alteração durante streaming escapava do callback assíncrono do editor. Liberar a mudança imediatamente trocaria permissões durante a execução. O exemplo de planejamento do Pi não resolve a fronteira de retries.

## Escolha e consequência

Separar intenção e modo ativo no runtime; tratar erros de submissão na TUI. Nem `turn_end` nem `agent_end` bastam. Antes de notificar `agent_settled`, tentar aplicar a última escolha válida. Esc conserva a intenção; saída ou troca de ramo a descarta. Não enfileirar comandos como texto do modelo.

`/ask`, `/plan` e `/build` solicitam a troca por `requestCielMode`, o mesmo método usado pelo RPC. `/mode` apenas consulta o modo atual e a troca pendente. `/plans execute` é uma ação separada: trocar de modo não aprova um plano.

**Evidência:** 008, investigação da TUI; [editor](../../packages/coding-agent/src/modes/interactive/interactive-mode.ts), `submitBusyInput`; [sessão](../../packages/coding-agent/src/core/session/agent-session.ts), `_applyPendingMode`.

## Verificação e limite

Ver [regressões](../../packages/coding-agent/test/suite/mode-transition.test.ts). Testar Enter e Alt+Enter, seis transições, falha de escrita e operação concorrente. `/build` não executa o plano.
