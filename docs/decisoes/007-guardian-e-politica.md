# ADR-007 — Separar orientação de autorização

**Estado:** Implementada; motivação reconstruída. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

O modelo pode ignorar orientações. Ao mesmo tempo, negar operações apenas por inferência de intenção pode gerar falsos positivos. O Pi oferece contexto e resultados de ferramentas.

## Escolha e consequência

O Guardian orienta a próxima inferência e a política Go classifica chamadas. O bloqueio não depende da adesão ao prompt. Essa interpretação vem do fluxo atual, não de uma rejeição formal do SkillGate. Obrigações verificáveis permanecem proposta.

**Evidência:** [Governança](../arquitetura/governanca.md), [Guardian](../../packages/coding-agent/src/core/governance/guardian.ts); 008:5486.

## Verificação e limite

Comparar `agent-session-guardian.test.ts` e `agent-session-governance.test.ts` em `packages/coding-agent/test/suite/`. Exigir evidência de bloqueio real antes de chamar uma orientação de regra.
