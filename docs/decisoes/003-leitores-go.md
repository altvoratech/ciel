# ADR-003 — Registrar leitores Go por manifesto

**Estado:** Mantida; experimental. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

A CLI local sabe consultar o histórico, mas o modelo não ganha uma ferramenta apenas porque o comando existe. O Pi separa registro e seleção.

## Escolha e consequência

O manifesto do binário fornece as definições para o registro TS. O modelo recebe consultas limitadas em vez de Bash para ler sessões. A recuperação decidiu manter o experimento inspirado em Host Tools. Não há prova de que os leitores tenham sido padrão nem de uma decisão posterior de desativá-los.

**Evidência:** [Revisão da regressão](../../plan/regressao-07496860a.md), decisões 2 e 3; [carregador](../../packages/coding-agent/src/core/tools/ciel-readers.ts).

## Verificação e limite

A inspiração nos Host Tools do Oh My Pi não exige um canal RPC novo. Com `CIEL_GO_READERS=1`, o [AgentSession](../../packages/coding-agent/src/core/session/agent-session.ts) reutiliza a seleção do Pi e os padrões do Ciel para ativar os dois leitores. A variável mantém a exposição de metadados e o custo de contexto opcionais. Uma ferramenta futura exige revisão explícita do contrato e da política.

Ativar como no [catálogo](../arquitetura/ferramentas-nativas.md) e executar `node scripts/ciel-readers.mjs`. A leitura síncrona passou da importação para a criação da sessão persistente. Falhas geram aviso sem impedir o uso das demais ferramentas.
