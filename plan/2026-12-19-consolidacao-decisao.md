# Decisão: uma implementação por responsabilidade

**Data:** 2026-12-19 · **Contexto:** fim da consolidação das variantes A/B
(plano em [`ciel-consolidar-variantes.md`](ciel-consolidar-variantes.md)).

## Problema

O commit "GPT Atlas" (`bdbb267fd`) deixou variantes lado a lado para a mesma
responsabilidade: `ask_question` e `question` para perguntas, `tasklist` e
`todo` para tarefas, e dois modos de planejamento (A, no `/ciel modo plan`, e B,
no `/plan` com rastreamento `[DONE:n]`). Nenhum script comparava as duas; só
havia testes funcionais de cada uma. Manter as duas dobra a superfície de
código, de prompt e de teste sem ganho claro.

## Auditoria

Os exemplos do Pi (`packages/coding-agent/examples/extensions/`) já fornecem a
base de `todo`, `question`, `subagent` e do modo de planejamento com widget. O
que o Ciel acrescenta por cima dessa base é o que importa: a política Go, a
aprovação do Guardian, o estado no ramo JSONL, o funcionamento em impressão e
RPC, as métricas e o orçamento do `ciel_delegate`. A UX de TUI dos exemplos
(editor inline, descrições por opção, questionário em abas, contagem `n/m` no
rodapé, cartões de plano) é desejável; a duplicação de ferramentas não.

## Decisão

Uma implementação por responsabilidade, com a UX dos exemplos sobre as
ferramentas do Ciel:

- `ask_question` absorve `question` (opções `{label, description?}`,
  questionário de 2 a 5 perguntas, editor inline). `question` foi removido.
- `tasklist` absorve `todo`. `todo`, `/todos` e `/ciel tarefas` saíram;
  `/tarefas` é a sobreposição única.
- Planejamento é um só modo. Sumiram a variante B, o sufixo ` B` e `plan-b.md`;
  o rastreamento `[DONE:n]`, o rodapé `plano n/m` e o cartão de conclusão
  passaram a valer para o modo único.
- `subagent` e `ciel_delegate` permanecem, cada um com seu papel (cadeia e
  especialistas; investigação paralela limitada e somente leitura).
- Comandos diretos de modo (`/analise`, `/plan`, `/build`) e o Git nativo
  (`merge`/`checkpoint`) passando pela política Go e pelo executor.

## Medição

`scripts/ciel-investigation.mjs` ganhou a variante `subagent` (scout), ao lado
de solo, mapa e `ciel_delegate`, para o A/B reproduzível que o usuário roda com
o próprio modelo (fora do CI). `scripts/ciel-smoke.mjs` cobre os comandos de
modo, `/tarefas`, `ask_question` com descrição por RPC e as negações de
`CIEL_PROTECTED_PATHS` e `CIEL_PERMISSION_GATE`.
