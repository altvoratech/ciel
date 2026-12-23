# ADR-008 — Descobrir recursos sob demanda

**Estado:** Implementada em `a79eba956`. A [ADR-012](012-ferramentas-e-indice-de-skills.md) substitui o padrão de busca compacta por um índice de nomes e descrições. Os caminhos e o conteúdo continuam sob demanda.

## Problema e alternativa

Catálogos completos têm custo de contexto. O Pi permite selecionar ferramentas e carregar skills. Ocultar demais também pode piorar a escolha do agente.

## Escolha e consequência

Usar busca compacta de skills quando disponível, conservar os modos `index` e `native` e respeitar seleção explícita. Diferenciar ferramentas registradas, declaradas ao modelo e chamáveis. O mecanismo não obriga o modelo a ler uma skill.

Para os [leitores Go](003-leitores-go.md), `CIEL_GO_READERS=1` solicita registro e seleção automática nas sessões persistentes com os padrões do Ciel. Isso não altera os padrões globais do Pi nem autoriza ferramentas adicionais.

**Evidência:** [Seleção](../../packages/coding-agent/src/core/tools/ciel-skills.ts), [contexto](../ciel.md#modos-e-contexto), 006 e 008.

## Verificação e limite

Comparar declarações e prompt no teste de modos; confrontar pedidos aberto e guiado na fase 7.3 antes de recomendar outra seleção padrão. A redução de tokens por si só não mede qualidade.
