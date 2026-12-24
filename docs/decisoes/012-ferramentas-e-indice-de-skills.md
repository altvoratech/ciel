# ADR-012 — Ferramentas de busca e índice de skills por padrão

**Estado:** Mantida a seleção de ferramentas. O índice que substituiu o catálogo compacto da [ADR-008](008-descoberta-e-selecao.md) passou a ser opcional. O [padrão contextual](../ciel.md#modos-e-contexto) sugere até três candidatas fora do prefixo, inclusive por nome parcial, e mantém a busca sob demanda. O custo menor de contexto não garante a mesma cobertura do índice.

## Problema e escolha

O Pi já registra `grep`, `find` e `ls`, mas sua seleção inicial não as declarava ao modelo. Isso obrigava o usuário a ativá-las ou o modelo a recorrer ao shell em Implementação. A [lista inicial](../../packages/coding-agent/src/core/settings/settings-defaults.ts) do Ciel inclui as três sem substituir `read`, `bash`, `edit` e `write`. Não há ferramentas novas nem ampliação da seleção gravada em conversas antigas.

No catálogo compacto, pedir “storybook” não mostrava `storybook-setup` automaticamente. Com acesso direto à busca e um leitor, o [índice](../../packages/coding-agent/src/core/tools/ciel-skills.ts) mostra todos os nomes e descrições elegíveis. O modelo busca o caminho e lê o arquivo se decidir usar a skill. O modo `compact` conserva a alternativa anterior; `native` inclui caminhos.

## Custo e verificação

No ensaio local com 93 skills e sem menção explícita, a seção compacta tinha 158 caracteres, o índice 36.312 e o catálogo com caminhos 50.321. Na CLI com provedor local simulado, as declarações de `grep`, `find` e `ls` juntas ocuparam 2.538 bytes de JSON. São medidas de contexto, não de qualidade ou custo faturado.

Confira [seleção e retomada](../../packages/coding-agent/test/default-tools-setting.test.ts) e [declarações, modos e privacidade das skills](../../packages/coding-agent/test/suite/agent-session-modes.test.ts). A escolha autônoma da skill certa não é garantida pelo índice.
