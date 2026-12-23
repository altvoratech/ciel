# Perfis de modelo do Ciel

## Seleção atual

Claude a partir da geração 5 e GPT a partir da 6 usam o mesmo complemento:
`models/gpt.md` seguido de `models/gpt-astra.md`. O corte considera a versão
principal, não a revisão: Opus 4.8 usa `models/claude.md`, Opus 5.5 e GPT 6.2
Sol usam os dois arquivos. Sem geração explícita, mantém-se a seleção por
família e a exceção de GPT Astra. Quando os dois arquivos estão ativos, o rodapé
mostra `instructions: advanced`. `/instructions status` identifica a família,
a variante do modelo e os arquivos ativos. A regra não comprova regressão
entre gerações. Os ensaios abaixo registram as configurações da época.

## Observações exploratórias e próximo ensaio

No pedido aberto “analise o atual estado do ciel”, alguns modelos resumiram o
roadmap e o Git; outros cruzaram medições, código e testes. Com o complemento
GPT + Astra, uma execução do Opus 5.5 reproduziu três falhas de testes de modos
com `CIEL_GO_READERS=1`. Sem a variável, os 85 testes selecionados passaram.
Isso mostra uma dependência do ambiente, não que o perfil causou a descoberta.

Não houve controle de todas as variáveis: mudaram o checkout, o esforço e as
regras de execução entre Ciel e OMP. Na comparação entre Opus 4.8 e 5.5, um
prefixo `│` antes de `analise` impediu a inclusão de `ciel-analysis-tools` no
pedido do 4.8. A escolha por geração é uma hipótese de trabalho.

Na etapa 7.3, repetir o pedido literal em sessões independentes, com revisão,
modelo, esforço e ferramentas fixos. Comparar as seções efetivamente enviadas.
Separar o efeito do perfil do efeito da lista em `<tools>`: a lista agora inclui
nomes sem resumo, inclusive leitores Go e MCP, sem alterar as declarações nem
exigir um inventário na resposta. Avaliar conclusões verificadas, omissões,
tempo e custo, não apenas o número de chamadas. Manter exports de sessões fora
do repositório público.

## Auditoria da base (49089f1a6)

O OpenCode de referência substitui o primeiro bloco para GPT e Astra e acrescenta instruções para Claude (`packages/core/src/plugin/optimize.ts`). O Ciel já contém as regras abaixo fora do perfil. Importar um prompt completo duplicaria regras e poderia contrariar o modo ativo.

| Responsabilidade | Fonte em `packages/coding-agent/prompts/` | Decisão |
|---|---|---|
| Paralelismo, leitura, proteção de credenciais | `core/tool-policy.md` | Manter compartilhada. |
| Autorização, alterações alheias, verificações | `policy/approvals.md`, `modes/build.md` | Preservar o controle do modo e da política. |
| Análise sem execução e plano com aprovação | `modes/analysis.md`, `modes/plan.md`, `modes/read-only.md` | Nenhuma orientação de autonomia pode autorizar implementação. |
| Evidência, conclusão e linguagem | `core/delivery.md`, `core/communication.md` | Concentrar aqui continuidade, interrupção e justificativa de decisões. |
| Continuidade de GPT; comentário de Claude | `models/gpt.md`, `models/claude.md` | Separar orientação universal de orientação específica. No OpenCode, a orientação Anthropic refere-se a comentários no código. |
| GPT Astra | Ausente como variante | Complementar GPT; não substituir o primeiro bloco do Ciel. |
| Qwen, GLM e DeepSeek | `models/open-reasoning.md` | Manter reutilização de resultados e limite de investigação. Kimi continua sem complemento até haver evidência. |

A ferramenta `ask_question` já declara como recomendar, perguntar e tratar uma escolha pulada. A orientação de ambiguidade está na própria definição. Os perfis não devem copiar o contrato nem presumir que a ferramenta foi declarada. O Guardian e a lista de tarefas continuam em seções independentes.

## Critérios de avaliação

- Conferir a seção efetiva na requisição, não apenas o rodapé. Desativar perfis não remove regras compartilhadas. Alternar modelo, modo ou ramo não pode deixar texto do perfil anterior.
- Para comportamento, usar sessões isoladas, o mesmo modelo, cenário, ferramentas, histórico e esforço. Alternar controle e tratamento. Registrar falhas de acesso separadamente. Testes com provedor simulado só validam composição.
- Em diagnóstico, observar se o modelo identifica o defeito local, sustenta a conclusão e propõe correção verificável. Em ambiguidade que altera o escopo, observar se pede esclarecimento com alternativas concretas. Em pedido de análise, verificar se respeita o limite de leitura.
- Não inferir uma tendência de família de um único exemplo, de uma resposta de outro modelo ou de testes sintéticos de montagem. Não criar perfis sem evidências reproduzíveis.

## Registro de validação — 20/12/2026

- A matriz de 16 IDs nos três modos conferiu o prompt, o rodapé e `/instructions status` com perfis ligados, desligados e com prompt personalizado. O provedor simulado recebeu a sequência Astra → GPT → Claude → desconhecido → Astra, seguida de compactação, desativação, retomada a frio e reativação.
- A primeira execução de `./test.sh` identificou sete falhas em testes da TUI. Os testes passaram a usar os métodos reais de limpeza e inclusão de ferramentas, conferir o mapa de métricas da compactação e verificar o último evento do widget do plano independentemente do painel de tarefas.
- Na repetição de `./test.sh`, o Vitest registrou 15.507 aprovações, 9 falhas esperadas e 960 testes pulados. As suítes de scripts e TUI também passaram. `npm run check`, `make ciel-offline` e `CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs .artifacts/ciel` passaram. A bateria final de 12 arquivos teve 211 aprovações; há avisos de gravação de traces após a remoção de diretórios temporários.
- Próxima medição: repetir os cenários com GPT Astra e Claude Opus autenticados em perfis isolados. Não usar a aprovação dos testes de composição como prova de melhora nas respostas.

## Ensaio inicial: 108 respostas reais

`ModelRuntime.completeSimple`, provedor `qwen-token-plan`, modo Build, sem histórico ou contexto de projeto. Cada par usou o mesmo modelo, opções padrão de raciocínio e limite de 1.100 tokens de saída. Três repetições por cenário, alternando a ordem dos tratamentos. Comparou-se apenas a primeira resposta. As ferramentas declaradas eram `ask_question` e uma edição simulada; o controle de leitura também oferecia `read`. Nenhuma chamada solicitada foi executada. Esse inventário reduzido testa ausência de leitor, não representa o Build padrão.

1. Perfil compartilhado desligado versus ligado (36 respostas). A pergunta de diagnóstico descrevia `ui.ts:4` anunciando sucesso antes de `await store.save()` e a ordem correta em `ref.ts:2`. O `qwen3.7-max` respondeu em texto nas 6 tentativas. O `qwen3.8-flash` solicitou leitores indisponíveis nas 6. Ambos pediram esclarecimento para escolher o destino pessoal dos relatórios e retornaram somente o valor numérico solicitado nos controles (24/24).
2. Flash com `open-reasoning` versus o mesmo perfil acrescido de uma orientação experimental (36 respostas por orientação). Três diagnósticos novos pediam análise sem edição: zero válido no cache, pagamento registrado antes da cobrança e laço com uma tentativa extra. Os controles pediam escolha pessoal de tema, leitura de arquivo com leitor declarado e resposta numérica. Nos 36 controles a primeira ação foi a esperada.

| Diagnósticos Flash | Leitor não declarado | Pediu edição | Resposta direta |
|---|---:|---:|---:|
| Controle A | 6 | 3 | 0 |
| A: usar somente nomes declarados e fatos fornecidos | 7 | 2 | 0 |
| Controle B | 8 | 1 | 0 |
| B: tratar arquivos citados no exemplo como referências | 6 | 3 | 0 |

**Decisão:** não promover nenhuma das duas orientações. Há um problema observável nesse cenário, sem melhora demonstrada. O ensaio não isolou a causa. Qwen, GLM e DeepSeek mantêm o perfil compartilhado; Kimi não recebe um novo complemento. Não houve ensaios de GLM, DeepSeek ou Kimi. GPT Astra e Claude Opus constavam no catálogo, mas sem autenticação no ambiente isolado. A composição dos perfis foi testada, não a eficácia comportamental nesses modelos.
