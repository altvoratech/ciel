# Ciel — identidade visual, organização da TUI e planos

**Base:** `82676d00e`, com alterações locais em andamento na fase 7.
**Referência de experiência:** Oh My Pi 19.7.0, adaptado à identidade e à arquitetura do Ciel.

## Objetivo

Tornar a experiência do terminal mais organizada, compacta e informativa,
inspirada no OMP, com identidade própria do Ciel e sem depender de Nerd Fonts.

Princípios:

- Reutilizar os componentes existentes do Pi e do Ciel, em TypeScript.
- Usar a paleta de `docs/ciel.svg` e a marca `>_ Ciel`.
- Usar caracteres Unicode convencionais.
- Priorizar informações relevantes para a atividade atual.
- Preservar a expansão dos detalhes e os dados originais das ferramentas.
- Manter a apresentação separada das regras de execução do agente.

## Divisão de responsabilidades entre os pacotes

O Ciel já usa `@earendil-works/pi-tui` para editor, listas, Markdown, cores,
layout e eventos. O próximo passo é compartilhar também a apresentação que
hoje se repete nos componentes do agente. O critério é poder usar a peça em
outro programa de terminal sem conhecer sessões, ferramentas ou modos do Ciel.

| Responsável | Decide | Exemplo |
| --- | --- | --- |
| `packages/tui/src` | Como desenhar e medir o conteúdo | Símbolos, conectores, recuo de continuação, truncamento e largura visível |
| `packages/coding-agent/src/modes/interactive` | Que conteúdo mostrar e quando atualizar | Tema escolhido, painel de tarefas, grupos de chamadas, expansão e atalhos |
| `packages/coding-agent/src/core` | O que aconteceu na sessão | Estado de cada tarefa, resultados, duração e restauração do ramo |

Exemplo: o agente sabe que uma investigação excedeu o prazo e fornece o
rótulo `prazo esgotado` e o estado visual de erro. A TUI desenha o marcador,
o ramo da árvore e as continuações conforme a largura. Ela não interpreta
`timeout`, tokens ou `toolCallId`. O fluxo de dependências é `coding-agent`
→ `tui`; a TUI pode ser testada com linhas sintéticas.

**Referência OMP (`b9a42ecc92`):** `packages/tui/src/theme/` implementa o
contrato visual e o controlador. `packages/coding-agent/src/ui/theme/service.ts`
liga o controlador às preferências da aplicação; `ui/tools/task/rows.ts`
e `ui/styles/tools/eval.ts` escolhem os estados e eventos que aparecem.
No Ciel, seguir o padrão de `EditorTheme` e `SelectListTheme`: o componente
recebe o estilo, e o agente adapta o tema ativo em `modes/interactive/theme/`.

### Primeira entrega — árvores de tarefas e delegações (concluída)

`packages/tui/src/components/tree.ts` expõe `Tree` com símbolos Unicode e
alternativa ASCII. `modes/interactive/theme/tree.ts` associa os estados às
cores do tema. Tarefas e delegações fornecem as linhas ao componente.

Comparação dos renderizadores com os mesmos dados antes e depois:

| Colunas | Antes | Depois |
| --- | --- | --- |
| 55 | A duração da delegação voltava à margem esquerda | Continua alinhada ao texto do ramo |
| 80 | A tarefa longa ocupava duas linhas e perdia o final | Uma linha na prévia; expansão mostra o texto completo |
| 120 | O corte fixo em 76 colunas persistia | A tarefa de exemplo aparece inteira |

`packages/tui/test/tree.test.ts` cobre largura, ANSI, símbolos e continuações.
`packages/coding-agent/test/suite/agent-session-modes.test.ts` compara o painel
ao vivo, após troca de ramo e após compactação e reabertura da sessão.

### Segunda entrega — grupos de ferramentas e CodeMode (concluída)

`ToolGroupComponent` usa `treePrefix` para alinhar os componentes de leitura
e busca e descontar o recuo nas coordenadas do mouse. O CodeMode mostra as
oito chamadas mais recentes em `Tree`, com a contagem de falhas ocultas.
Ao expandir, exibe os argumentos e erros disponíveis em cada ramo. Os testes
`tool-group.test.ts` e `codemode-renderer.test.ts` cobrem as três larguras.

### Terceira entrega — densidade de leitura (concluída)

Leituras agrupadas mostram caminho, intervalo e contagem em uma linha, sem
fundo de sucesso. O rodapé reserva espaço para o medidor de contexto e prioriza
custo e falhas. A orientação comum sugere tabelas Markdown para comparações.

### Quarta entrega — conversa, ferramentas e autocomplete

As margens identificam Você e Ciel. O editor delimita a entrada e o rodapé
aproxima o medidor do percentual de contexto. Em `tmux`, a conversa com
tabela foi exibida em 55, 80 e 120 colunas nos temas Ciel, claro e escuro,
incluindo retomada com `--continue`.

Correção após o uso real: a primeira versão do editor só tinha os cantos
arredondados e o cursor ficava na mesma coluna deles, fora da caixa. A caixa
agora é fechada, com trilhos laterais e um espaço interno. O texto quebra
quatro colunas mais estreito, o clique do mouse compensa o deslocamento e
abaixo de 20 colunas voltam as linhas simples. Verificado em 197, 80, 55 e 21
colunas, com texto longo e caracteres largos.

### Quinta entrega — gramática dos blocos de ferramentas

Na sessão real, as linhas agrupadas tinham dois espaços entre o conector e o
`✓`, o total terminava uma coluna antes da dica `ctrl+o`, `ls` mostrava o verbo
e a leitura não, os caminhos eram absolutos e a dica se repetia em cada grupo.
Os blocos isolados usavam a palavra `OK`, e o rótulo `Ciel` ocupava a linha em
branco que o separava das ferramentas.

```text
 ┌ Read (2) · 6 ms ──────────────────── ctrl+o to expand ┐
 │ ├─ ✓ ls   src                                  1 item │
 │ └─ ✓ read a.txt                               3 lines │
 └───────────────────────────────────────────────────────┘

 ┌ ✓ 4 ms  Ajustar a.txt ────────────────────────────────┐
 │ edit a.txt  +1 -1                                     │
 └───────────────────────────────────────────────────────┘
```

- Linha agrupada: `✓ verbo alvo` com a coluna do verbo em quatro células,
  caminho relativo ao diretório de trabalho (`~` fora dele) e resumo na borda
  direita, sem preenchimento extra do `Box`.
- O grupo usa a margem `outputPad` das mensagens e responde à configuração.
- A dica de expansão aparece só no grupo mais recente; Ctrl+O e o clique
  continuam valendo para todos.
- Estado dos blocos isolados: `✓`, `◉ Em andamento`, `○ Preparando`, `× Erro`.
- `edit` perde as linhas vazias internas; o rótulo `Ciel` volta a ter a linha
  em branco acima.

`grep`, `find` e `ls` agrupados resumem as linhas ou itens retornados.
O aviso de resultado parcial substitui a contagem quando há limite.
`write` mostra linhas gravadas e `edit` mostra adições e remoções junto ao
diff. Bash e MCP usam prévias sem linha vazia. O mapa já resume totais e
o CodeMode já agrega as chamadas na árvore.

O agente fornece comandos `grupo:nome`. A TUI agrupa pelos dois-pontos,
preserva a busca ao abrir o grupo e não depende de `skill:`.

Recursos Markdown do Pi: tabelas para comparações, listas para etapas,
links para referências e blocos de código para exemplos. Diagramas simples
podem usar texto monoespaçado; o terminal não interpreta Mermaid.

### Sexta entrega — caixas com estado persistente

Na sessão `01a28a21`, o fundo dos blocos de Bash só aparecia durante a execução
e sumia no sucesso, que ficava indistinguível do texto ao redor. Cada bloco
passa a seguir o `.tool-execution` do export HTML:

```text
 ┌ ✓ 17 ms  Classificar arquivos soltos ─────────────────┐
 │ Bash · timeout 10s · ctrl+o to expand                 │
 │ find /home/g -maxdepth 1 -type f → sort       ✓  4 ms │
 ├───────────────────────────────────────────────────────┤
 │ .zprofile   4 KB                                      │
 └───────────────────────────────────────────────────────┘
```

- Estado, duração e finalidade na borda superior; chamada acima da régua e
  resultado abaixo.
- Fundo por estado, também depois de concluir: `toolPendingBg`,
  `toolSuccessBg` e `toolErrorBg`. O grupo assume o pior estado dos filhos.
- Comandos do Bash com realce de sintaxe; etapas não executadas ficam
  atenuadas.
- Os renderers recebem `framed` e `outputPad: 0`; `toolActivity()` devolve
  vazio dentro da caixa, então extensões ganham o mesmo cabeçalho.

## Referência visual

```text
── Tarefas · 3 ─────────────────────────────────────────────

   ├─ [x] Ler a estrutura do projeto
   ├─ [ ] Mapear dependências
   └─ [ ] Avaliar riscos e cobertura


── Investigando a estrutura do projeto ─────────────────────

   Leitura (3)
   ├─ docs/ciel.md
   ├─ package.json
   └─ README.md

   3 arquivos · 428 linhas · 86ms


TAREFAS
 └─ Progresso · 1/3
    ├─ [x] Ler a estrutura do projeto
    ├─ [ ] Mapear dependências
    └─ [ ] Avaliar riscos e cobertura


 >_ Ciel · GPT-6.3 Astra · xhigh · ~/projetos/ciel · main
 Implementação · (sub) ━━━━━ 11% ──────────────────── 1M
 ╰─ █
```

## Fase 0 — Diagnóstico e referência

- Revisar o estado do checkout e registrar a aparência atual da TUI.
- Capturar sessões em 55, 80 e 120 colunas.
- Verificar terminais com menos de 18 linhas.
- Identificar informações repetidas e medir o espaço de ferramentas e rodapé.
- Usar provedor simulado e perfis temporários.

**Aceite:** referência reproduzível para comparar as próximas etapas.

## Fase 1 — Identidade visual Ciel

| Elemento | Cor |
| --- | --- |
| Marca | `#72f5dc` |
| Texto principal | `#f4faff` |
| Destaque ativo | `#a0f5ef` |
| Texto secundário | `#c4eeff` |
| Divisórias | `#285887` |
| Superfícies | `#13284b` |
| Fundo | Nativo do terminal |

- Criar o tema Ciel e a representação `>_ Ciel`.
- Padronizar títulos, estados, caminhos e métricas.
- Reduzir fundos coloridos em grandes blocos.
- Preservar a escolha dos demais temas.
- Validar terminais com 256 cores e True Color.

**Arquivos:** `docs/ciel.svg`, `packages/coding-agent/src/modes/interactive/theme/`,
`packages/coding-agent/src/cli/startup-ui.ts`.

**Aceite:** interface reconhecível como Ciel, legível com fontes monoespaçadas comuns.

## Fase 2 — Organização das ferramentas

```text
── Verificando dependências ───────────────────────

   Leitura (3)
   ├─ package.json
   ├─ tsconfig.json
   └─ Makefile

   3 arquivos · 62ms
```

- Usar a intenção `i` como título quando disponível.
- Separar intenção, operação, resultado e duração.
- Agrupar leituras e buscas consecutivas relacionadas.
- Mostrar falhas individualmente e manter resultados extensos recolhidos.
- Preservar expansão individual, Ctrl+O e a visualização semântica do Bash.
- Padronizar MCP, CodeMode e mapa.
- Evitar duplicação de chamadas internas do CodeMode.

O agrupamento é apenas visual; cada chamada mantém seu `toolCallId`.

**Arquivos:** `src/modes/interactive/components/tool-execution.ts`,
`src/modes/interactive/interactive-mode.ts`, `src/core/tools/render-utils.ts`,
`src/core/tools/renderers/`.

**Aceite:** menos espaço vertical para operações repetitivas, com todos os
resultados originais acessíveis, inclusive após retomada.

## Fase 3 — Painel persistente de tarefas

- Reorganizar histórico da conversa e painel acima do editor.
- Destacar a tarefa em andamento, atenuar concluídas e identificar bloqueadas.
- Limitar a prévia a cinco tarefas relevantes e resumir o restante.
- Recolher o painel em terminais baixos e ocultar ao concluir todas as tarefas.
- Restaurar o estado ao navegar com `/tree` e preservar `/ciel tarefas`.

**Arquivos:** `core/tools/conversation.ts`,
`core/tools/renderers/conversation.ts`, `core/tools/tasklist.ts`,
`modes/interactive/chat-viewport.ts`.

**Aceite:** acompanhar o plano sem procurar mensagens anteriores.

## Fase 4 — Barra de status e editor

```text
 >_ Ciel · Qwen 3.8 Max · xhigh · ~/projetos/ciel · main
 Implementação · $0.42 ━━━━━━━ 18% ─────────────── 262k
 ╰─ █
```

- Integrar a barra à borda do editor.
- Criar medidor horizontal proporcional ao contexto.
- Abreviar caminhos e priorizar a ocultação de segmentos.
- Reutilizar o acompanhamento de `LiveRun` e preservar avisos de espera.
- Avaliar contadores Git com atualização assíncrona e cache.
- Preservar cursor, seleção e edição multilinha.

**Arquivos:** `components/footer.ts`, `components/custom-editor.ts`, `live-run.ts`,
`core/terminal/footer-data-provider.ts`, `packages/tui/src/components/editor.ts`.

**Aceite:** editor compacto e estável durante digitação, streaming e redimensionamento.

## Fase 5 — Métricas por pedido

- Diferenciar métricas do pedido e acumuladas da sessão.
- Calcular pelo ramo selecionado, sem dupla contagem em tentativas e delegações.
- Restaurar as métricas ao retomar uma sessão.
- Evitar cálculos completos a cada atualização visual.

**Aceite:** cada pedido possui resumo consistente com a sessão registrada.

## Fase 6 — Visualização de delegações

- Apresentar investigações paralelas em árvore, com progresso individual.
- Diferenciar fila, execução, conclusão, cancelamento e erro.
- Exibir orçamento e timeout quando registrados e preservar resultados parciais.
- Recuperar a apresentação após `--continue`.

**Referências:** `core/delegation/ciel-delegate.ts`, `core/tools/renderers/ciel-delegate.ts`.

**Aceite:** acompanhar investigações sem misturá-las às tarefas do plano principal.

## Fase 7 — Autocomplete organizado

```text
╰─ /█

  → skill:       78 skills
    model        Qwen 3.8 Max
    thinking     xhigh
    ciel         Implementação
```

- Agrupar skills em uma única entrada inicial.
- Expandir o catálogo ao selecionar `skill:` e preservar busca direta pelo nome.
- Mostrar descrições dinâmicas, alinhar colunas e usar a paleta Ciel.
- Respeitar `autocompleteMaxVisible` e preservar extensões, templates e mouse.

**Arquivos:** `packages/tui/src/autocomplete.ts`,
`components/select-list.ts`, `core/terminal/slash-commands.ts`.

**Aceite:** digitar `/` apresenta um menu útil mesmo com centenas de skills.

## Fase 8 — Apresentação e persistência de planos

### Apresentação visual

- Título com a identidade Ciel, objetivo e resumo de fases.
- Fases numeradas com divisórias e etapas hierárquicas.
- Arquivos e comandos destacados; riscos, dependências e critérios visíveis.
- Tabelas adaptáveis à largura; marcadores Markdown desnecessários ocultos.
- Fases expansíveis e navegação por teclado e mouse.

### Orientação do modelo

Definir estrutura consistente em `prompts/modes/plan.md`: título, objetivo,
diagnóstico, decisões técnicas, fases, arquivos afetados, dependências, riscos,
verificações e critérios de aceite. O modelo produz Markdown convencional e a
TUI cuida da apresentação.

### Armazenamento

Biblioteca pessoal:

```text
~/.ciel/agent/projects/<hash>/plans/
├── 2026-12-17-redesign-tui.md
└── 2026-12-17-revisao-prompts.md
```

Exportação versionada no projeto, quando pedida:

```text
projeto/plan/ciel-tui-identidade-visual.md
```

O destino padrão é a biblioteca pessoal; exportar para `plan/` é uma ação
explícita.

### Comandos

| Comando | Função |
| --- | --- |
| `/plano` | Abrir o plano atual |
| `/plano salvar` | Salvar na biblioteca pessoal |
| `/plano exportar` | Exportar para `plan/` do projeto |
| `/planos` | Listar planos salvos |
| `/plano revisar` | Solicitar ajustes ao modelo |
| `/plano executar` | Iniciar a implementação após confirmação |

O salvamento é local e explícito. O modelo continua sujeito às restrições do
modo Planejamento e salvar não inicia execução.

### Execução em outra sessão

O plano salvo pode ser carregado em outra sessão ou com outro modelo. Antes de
executar, o modelo deve conferir arquivos e premissas atuais. O Markdown é a
referência do planejamento; a `tasklist` é o estado operacional da execução.

## Fase 9 — Validação e documentação

- Testar 55, 80 e 120 colunas e terminais com menos de 18 linhas.
- Validar streaming, ferramentas paralelas, expansão e aprovações.
- Validar cancelamento de delegações, `/tree`, compactação e `--continue`.
- Medir o consumo de linhas e o desempenho em sessões extensas.
- Executar as verificações do repositório e atualizar a documentação.

Usar os testes existentes, `tmux`, provedor local e perfis temporários de
`TESTING.md`.

## Ordem de prioridade

| Ordem | Entrega | Impacto visual |
| --- | --- | --- |
| 0 | Diagnóstico e referência | — |
| 1 | Identidade visual | Alto |
| 1.1 | Símbolos e árvores compartilhados na TUI | Alto |
| 2 | Organização das ferramentas | Muito alto |
| 3 | Painel de tarefas | Muito alto |
| 4 | Barra de status e editor | Muito alto |
| 7 | Autocomplete | Alto |
| 5 | Métricas por pedido | Alto |
| 6 | Delegações | Médio |
| 8 | Apresentação e persistência de planos | Alto |
| 9 | Validação e documentação | — |

A frente de apresentação evolui em paralelo à fase 7 de qualidade da
investigação. A implementação preserva a arquitetura TypeScript da TUI e não
importa dependências do OMP.
