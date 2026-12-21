# ADR-003 — Registrar leitores Go por manifesto

**Estado:** Mantida; experimental. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

A CLI local sabe consultar o histórico, mas o modelo não ganha uma ferramenta apenas porque o comando existe. O Pi separa registro e seleção.

## Escolha e consequência

O manifesto do binário fornece as definições para o registro TS. O modelo recebe consultas limitadas em vez de Bash para ler sessões. A recuperação decidiu manter o experimento inspirado em Host Tools. Não há prova de que os leitores tenham sido padrão nem de uma decisão posterior de desativá-los.

**Evidência:** [Revisão da regressão](../../plan/regressao-07496860a.md), decisões 2 e 3; [carregador](../../packages/coding-agent/src/core/ciel-readers.ts).

## Verificação e limite

Ativar como no [catálogo](../arquitetura/ferramentas-nativas.md) e executar `node scripts/ciel-readers.mjs`. A importação síncrona ainda acopla o início da CLI à disponibilidade do binário.
