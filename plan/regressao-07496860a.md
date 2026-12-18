# Regressão pós-07496860a: reconstrução arquivo a arquivo

Referência boa: `07496860a`. Estados analisados: `793d9b340` (main), `0b402e296`
(snapshot da árvore concorrente, `protecao/antes-07496860a`) e o patch não
commitado sobre `07496860a` (`restauracao/07496860a`). Decisão vigente: a
exibição da sessão no terminal usa inglês (`docs/ciel.md` em 0b402e296).

## Resultado

1. Nenhum estado preservado tem conteúdo corrompido. Não há marcadores de
   conflito, trechos truncados nem duplicados. `0b402e296` compila, passa em
   `npm run check`, em `go test ./internal/...` e em `./test.sh`, sem nenhuma
   falha nova em relação a `07496860a`. Ele inclusive corrige um teste que falha
   na referência (matriz da Task 1).
2. Os sintomas relatados (testes quebrados e arquivos corrompidos) aconteceram na
   árvore não commitada, entre 06:03 e 10:18. Esses estados intermediários não
   foram guardados e não podem ser reconstruídos pelo git.
3. `0b402e296` funde o trabalho de três escritores, e o resultado é quase todo
   coerente. Há quatro tipos de divergência:
   - uma contradição entre código e documentação (rótulo da resposta);
   - documentação desatualizada (`plan/ciel-tui-identidade-visual.md`, exemplo
     do README, uma linha do CHANGELOG);
   - mudanças de comportamento sem documentação, que precisam da sua decisão;
   - o patch não commitado, que reaplica parcialmente uma mudança de
     `0b402e296` com uma implementação divergente.
4. A restauração para `07496860a` descartou cerca de 3000 linhas coerentes e
   testadas. A regressão mais concreta hoje é essa perda, não a corrupção.

## Classes

| Classe | Significado |
|---|---|
| A | Intencional, documentada em CHANGELOG/docs ou coberta por teste, coerente com a decisão de inglês |
| B | Colisão: mesma intenção implementada de formas diferentes ou trabalho sobrescrito |
| C | Texto ou documentação desatualizado |
| D | Mudança de comportamento sem documentação; precisa de decisão |
| E | Falha na matriz (vazia) |

---

## 1. Reconstrução em três vias (arquivos tocados por 793d9b340 e 0b402e296)

### `src/modes/interactive/components/tool-execution.ts` (`updateDisplay`, linha ~320)

| Estado | `bgFn` |
|---|---|
| 07496860a | pendente → `toolPendingBg`; erro → `toolErrorBg`; sucesso → `toolSuccessBg` |
| 793d9b340 | sucesso **agrupado** → `undefined`; os demais como antes |
| 0b402e296 | todo sucesso → `undefined`; além disso `setPaddingX(this.grouped ? 0 : this.outputPad)` |
| patch não commitado | todo sucesso → `undefined`, **sem** a mudança de padding |

Impacto: 0b402e296 generaliza a regra do 793d, conforme documentado ("Successful
tool blocks no longer get a background"). O patch reaplica só a primeira metade
e deixa as linhas agrupadas com o padding antigo. Classe 0b402e296: **A**.
Classe do patch: **B**.

### `src/core/tools/renderers/edit.ts` (`getEditHeaderBg`, linha ~117)

| Estado | prévia que aplica |
|---|---|
| 07496860a / 793d9b340 | `(text) => theme.bg("toolSuccessBg", text)` |
| 0b402e296 | `(text) => text`; o `Box` passa de `(1, 1)` para `(1, 0)`; os `Spacer` saem; o cabeçalho ganha `+N -M` |
| patch não commitado | retorna `undefined` e muda a assinatura para `((text) => string) \| undefined` |

Impacto: duas implementações da mesma intenção. É a evidência direta de escrita
concorrente sem coordenação (G3). O patch não traz os `+N -M` nem a remoção dos
`Spacer`. Classe 0b402e296: **A**. Classe do patch: **B**.

### `src/modes/interactive/components/tool-group.ts`

- 07496860a: rótulos `Leitura`/`Busca`; sem dica nem margem.
- 793d9b340: dica `ctrl+o detalhes`, só em grupos de leitura (`this.kind === "read"`).
- 0b402e296: rótulos `Read`/`Search`; dica `ctrl+o to expand` em qualquer tipo, só
  no grupo mais recente (`setHint`, controlado por `InteractiveMode.lastToolGroup`);
  margem `outputPad` própria (`setOutputPad`); mouse compensado por `renderedPad`.
- Impacto: substitui a variante PT do 793d. Documentado no CHANGELOG ("Only the
  newest group shows the expansion hint"). **A**.

### `src/core/tools/renderers/read.ts`

- 793d9b340: a linha agrupada é montada inline (`TruncatedText` + `✓`) e o resumo
  sai em PT (`linhas`, `leitura parcial`, `saída truncada`, `Imagem`).
- 0b402e296: a montagem passa para `grouped-row.ts` (`groupedLabel`, `groupedRow`,
  com a coluna de verbo de 4 células) e o resumo sai em EN. **A**.

### `src/modes/interactive/components/footer.ts`

- 793d9b340: custo primeiro (`unshift`), reserva de 8 células para o medidor e
  resumo do pedido também quando ocioso (`Pedido: …`, duração).
- 0b402e296: os contadores passam a uma variável `counters` com cor própria; a
  marca usa `APP_TITLE` em vez de `"Ciel"` fixo e aparece a partir de 55 colunas;
  `currentRequest` → `requestProgress` (mesma contagem do transcript); o resumo
  só aparece **enquanto** o pedido roda (`running`); entra `showNotice`, que dura
  4 s; o prefixo `~$` vira `$`.
- Impacto: o resumo do pedido concluído sai do rodapé. Isso está documentado
  ("The footer shows request counts only while a request runs"), e o teste
  correspondente foi removido de `footer-width.test.ts`. **A**.

### `packages/tui/src/components/truncated-text.ts`

- 793d9b340: acrescenta o sufixo à direita.
- 0b402e296: limita o padding a `floor((width-1)/2)`, permite largura disponível 0
  e acrescenta `truncated-text.test.ts`. **A**.

### Demais arquivos em comum

| Arquivo | 793d9b340 | 0b402e296 | Classe |
|---|---|---|---|
| `prompts/core/communication.md` | sugere tabelas Markdown | regra de idioma pelo pedido atual, ignorando o idioma de resultados de ferramentas; tabelas compactas | A |
| `test/footer-width.test.ts` | reserva do medidor | testes do rodapé só durante a execução e da notificação | A |
| `test/tool-group.test.ts` | `Leitura (2)` | `Read (2)`, dica no grupo mais recente, margem e mouse | A |
| `packages/tui/CHANGELOG.md` | sufixo do `TruncatedText` | agrupamento `group:name` | A |
| `plan/ciel-tui-identidade-visual.md` | 3ª entrega | 4ª e 5ª entregas com exemplos em PT (`Leitura (2)`, `3 linhas`) e rótulo `Ciel` | **C** |

---

## 2. Patch não commitado (`restauracao/07496860a`, 10:19:59–10:20:03)

| Arquivo | Antes (07496860a) | Alteração | Impacto | Classe |
|---|---|---|---|---|
| `renderers/edit.ts` | sucesso com `toolSuccessBg` | `return undefined`, tipo de retorno opcional | diverge de `0b402e296` (`(text) => text`) | B |
| `tool-execution.ts` | sucesso com `toolSuccessBg` | sucesso → `undefined` | reaplicação parcial, sem o padding agrupado | B |
| `test/tool-execution-component.test.ts` | — | +25 linhas: o fundo de erro aparece; o Bash bem-sucedido não tem fundo ao vivo nem no replay; o `edit` não tem `toolSuccessBg` | o teste de replay é útil e não existe em `0b402e296` | B (teste reaproveitável) |

Recomendação: descartar o código do patch em favor de `0b402e296` e reaproveitar
o teste `clears the running background when Bash succeeds, including on replay`.
O patch está preservado em
`/tmp/claude-1000/-home-g-projetos-ciel/14edf4b5-daa7-4c61-8aae-4a6b20789a25/scratchpad/nao-commitado.patch`
(sha256 `21c9e165…5e51`).

---

## 3. Reconstrução dos 102 arquivos (07496860a → 0b402e296)

Formato: `+adições/−remoções`. "Antes" é o estado em 07496860a.

### 3.1 Go (`internal/`, `cmd/`)

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `cmd/ciel-readers/main.go` | +109 | não existia → binário com `--manifest` e os leitores `ciel_history` (lista de sessões, limite 1–50) e `ciel_metrics` (métricas de uma sessão); valida JSON com `DisallowUnknownFields` | novo recurso, ativo só com `CIEL_GO_READERS=1` (hoje só em `scripts/ciel-readers.mjs`); fora do CHANGELOG | D |
| `internal/digest/session.go` | +48/−8 | `activity` sem tempos → `Timeline []modelStep` (modelo, diretas, aninhadas, `Advised`), `ModelMs`, `ElapsedMs`; marca `Advised` quando o `system` seguinte traz a seção `ciel-guardian` | o digest ganha tempo por chamada; consumido por `digest.js` | A |
| `internal/digest/timeline_test.go` | +30 | novo: 2 chamadas, 1 direta e 1 aninhada, 1 orientação, 12 s no total e 5 s de modelo | cobre o item acima | A |
| `internal/metrics/events.go` | +2/−1 | `toolName` conhece `ciel_history` e `ciel_metrics` | parte dos leitores Go | D |
| `internal/metrics/readers_test.go` | +18 | novo: nomes conhecidos ficam; desconhecidos viram `other` | parte dos leitores Go | D |
| `internal/policy/policy.go` | +17/−3 | o modo somente leitura libera `ciel_history`/`ciel_metrics`; Bash/PowerShell negados recebem a instrução de não insistir; `unknown()` passa a dar motivo específico por regra | motivos: A. Liberação dos leitores: D | A/D |
| `internal/policy/recovery_test.go` | +23 | novo: motivos de `target-directory`, `escrita-alvo-dinamico` e modo `ask` | cobre o item acima | A |
| `internal/policy/shell.go` | +2/−1 | `mv/cp/install/ln -t` → `errTarget` genérico vira Deny `target-directory` com orientação | a chave da regra está em inglês, enquanto as vizinhas estão em PT (`alvo-indireto`) | A |

### 3.2 Rust

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `cmd/ciel-bash-view/src/main.rs` | +16/−51 | `stage()` reescrevia `echo`/`printf` → `print(...)` e `head`/`tail` → `primeiras/últimas N` → agora mostra cada etapa como foi escrita | menos código, mais fiel; documentado no CHANGELOG | A |

### 3.3 Prompts e schema

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `prompts/core/communication.md` | +3/−1 | idioma do usuário → idioma do pedido atual, ignorando o de resultados; tabelas compactas | ver seção 1 | A |
| `prompts/guardian/{batch,edit-repeat,edit,failures,pace,partial,paths,policy,repeat,search,thinking}.md` | 11 × +1 | não existiam → um texto por sinal do guardião, com placeholders `{{…}}` | lidos por `guardian.ts` via `loader.ts` | A |
| `prompts/modes/build.md` | +1/−1 | "envie todas as edições numa chamada, sem reler" → "agrupe edições com âncora única verificada; separe as incertas; após falha ou mudança externa, releia as linhas afetadas" | reduz sobrescrita cega, relevante para G3 | A |
| `prompts/modes/plan.md` | +1/−1 | fases `## Fase N — …` → `## 1 — …`, títulos no idioma da resposta | `ciel-plans.ts` aceita os dois formatos (`numberedHeading`) | A |
| `prompts/tools/codemode.md` | +1/−1 | acrescenta "localize com grep antes de fatiar" e "emita texto, não arrays" | documentado em Fixed | A |
| `schemas/theme.schema.json` | +1/−1 | descrição de `toolSuccessBg` | acompanha a remoção do fundo de sucesso | A |

### 3.4 Núcleo (`src/core`, sem tools)

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `agent-session.ts` | +87/−12 | (1) `agentDir` na config; (2) eventos `ciel_thinking_loop` e `ciel_plan_error`; (3) `_saveCompletedPlan` salva sozinho o plano completo no modo plan, só em sessão persistida, e registra a entrada `ciel-plan`; (4) `getCurrentPlanText()` recupera o plano pela última resposta ou pela entrada `ciel-plan`; (5) seção `ciel-analysis-tools` quando o pedido começa com "análise" | (1)–(4) documentados no README/CHANGELOG: A. (5) sem documentação: D | A/D |
| `ciel-mode.ts` | +9 | `readerNames` inclui `goReaders`; `Guardian` criado por execução | liga o guardião | A |
| `ciel-plans.ts` | +55/−10 | `numberedHeading`, `isCompletePlan`; `nextAvailablePath` (checa e depois grava, sujeito a corrida) → `writePlan` com `flag: "wx"` e nova tentativa em `EEXIST`; não duplica um plano idêntico de outro dia | corrige a corrida de nome (TOCTOU, a checagem e a gravação acontecem em momentos separados) | A |
| `ciel-readers.ts` | +58 | novo: lê o manifesto de `.artifacts/ciel-readers` com `execFileSync` **na importação do módulo** | com a flag e sem o binário, a importação lança erro e derruba a CLI; o caminho é montado com `getPackageDir() + "../../.artifacts"` em vez de um helper de `config.ts` | D |
| `export-html/digest.js` | +22/−8 | tempos por turno e tabela por chamada; o filtro passa a `.digest-turn-row` | consome o `Timeline` do Go | A |
| `export-html/template.js` | +9 | `codemode`/`ciel_consulta` exibidos como JavaScript, sem o cabeçalho `Script completed` | documentado em Fixed | A |
| `guardian.ts` | +289 | novo: sequências (repetição, falhas, buscas vazias), ritmo da investigação, falhas aninhadas, caminhos ausentes, edições repetidas; nunca promove a saída de ferramentas a texto de sistema | coberto por `agent-session-guardian.test.ts` e `guardian-loop.test.ts` | A |
| `thinking-loop.ts` | +117 | novo: detector de raciocínio repetido (período por função de prefixo e similaridade de frases) | alimenta `ciel_thinking_loop` | A |
| `prompts/loader.ts` | +1 | tipo `guardian/*` | — | A |
| `request-metrics.ts` | +86/−66 | refatora em `startTurn`/`addEntry`/`summarize`; conta `nestedCalls`; acrescenta `requestProgress`; textos em EN | as contagens passam a incluir chamadas aninhadas (documentado) | A |
| `sdk.ts` | +1 | repassa `agentDir` | — | A |

### 3.5 Ferramentas e renderers

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `tools/bash.ts` | +2/−2 | `header?: Text` → `Container` | acompanha o renderer | A |
| `tools/edit-diff.ts` | +15/−4 | o primeiro erro de casamento abortava → agora acumula todos ("No edits applied. …", até 12) | muda o contrato de erro de uma função compartilhada com o Pi; não está no CHANGELOG | D |
| `tools/find.ts` | +39/−14 | busca vazia → orientação de recuperação, uma vez por raiz e padrão em cada pedido; `details.empty` | documentado em Added | A |
| `tools/index.ts` | +2 | `createAllToolDefinitions` inclui `goReaders` | parte dos leitores Go | D |
| `tools/render-utils.ts` | +25/−6 | `displayPath` (relativo ao cwd ou `~`); estados `✓`, `◉ Running`, `○ Preparing`, `× Error` | documentado | A |
| `tools/tasklist.ts` | +2/−1 | descrição reescrita | — | A |
| `tools/tool-definition-wrapper.ts` | +1/−1 | `i` "no idioma do usuário" → "no idioma da resposta" | coerente com `communication.md` | A |
| `renderers/bash.ts` | +51/−30 | texto único → um componente por linha (`TruncatedText` com código de saída e tempo à direita); textos em EN; sem `Spacer` | documentado | A |
| `renderers/ciel-delegate.ts` | +11/−13 | estados e rótulos em EN | — | A |
| `renderers/ciel-map.ts` | +11/−12 | `Intl` `pt-BR` → `en-US`; rótulos em EN | — | A |
| `renderers/conversation.ts` | +10/−10 | tarefas e perguntas em EN | — | A |
| `renderers/edit.ts` | +17/−10 | ver seção 1 | — | A |
| `renderers/find.ts`, `grep.ts`, `ls.ts` | +24/−10, +24/−13, +23/−10 | `formatXTarget` sem o verbo; linha compacta via `groupedSearch` dentro do grupo; `displayPath` | documentado | A |
| `renderers/grouped-row.ts` | +45 | novo: `compactGroup`, `groupedLabel`, `groupedRow`, `groupedSearch` | base comum das linhas agrupadas | A |
| `renderers/read.ts` | +21/−16 | ver seção 1 | — | A |
| `renderers/write.ts` | +14 | recolhido mostra `write path · N lines · ctrl+o to expand` | documentado | A |
| `extensions/codemode/renderer.ts` | +5/−3 | textos em EN | — | A |
| `extensions/mcp/recall-descriptions.ts` | +41 | novo: traduz quatro descrições do servidor Recall por igualdade exata de texto | acopla o código ao texto de um servidor externo; qualquer revisão no servidor desliga a tradução sem aviso | D |
| `extensions/mcp/tools.ts` | +7/−4 | usa a tradução acima; `toolActivity` na chamada MCP; `Spacer` só quando expandido | tradução: D. Demais: A | A/D |

### 3.6 Modo interativo

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `components/assistant-message.ts` | +11/−1 | não havia rótulo → `TruncatedText(message.model)` acima do primeiro bloco de resposta | **contradição**: o CHANGELOG e o plan citam o rótulo `Ciel`; o código e o teste usam o ID do modelo (`gpt-4o-mini`) | B/C |
| `components/custom-editor.ts` | +28/−3 | caixa arredondada com trilhos quando há barra de status e ≥ 20 colunas; mouse compensado | documentado | A |
| `components/footer.ts` | +71/−57 | ver seção 1 | — | A |
| `components/tool-execution.ts` | +4/−2 | ver seção 1 | — | A |
| `components/tool-group.ts` | +33/−9 | ver seção 1 | — | A |
| `components/user-message.ts` | +8/−2 | a linha 0 (margem do `Markdown`, `paddingY = 1`) vira o rótulo `You` | não perde conteúdo porque o padding é fixo | A |
| `interactive-mode.ts` | +50/−35 | `showNotice` em 15 confirmações; `ToolGroupComponent(kind, outputPad)` e `lastToolGroup`; planos com `agentDir` e `getCurrentPlanText()` (o guard `isPlanMarkdown` vai para a sessão); textos iniciais em EN | documentado | A |
| `live-run.ts` | +18/−11 | estados em EN; `Guardian · Repeated reasoning` | — | A |
| `theme/theme-tokens.ts` | +4/−1 | descrição de `toolSuccessBg` | — | A |
| `modes/print-mode.ts` | +2 | `ciel_plan_error` vai para stderr | RPC e JSON recebem o evento bruto | A |

### 3.7 TUI

| Arquivo | ± | Antes → Alteração | Impacto | Classe |
|---|---|---|---|---|
| `tui/src/autocomplete.ts` | +41/−29 | só `skill:` era agrupado → qualquer `prefixo:nome` vira namespace | documentado no CHANGELOG da TUI; risco: um comando de extensão com `:` vira um grupo de um item | A (risco no Review Focus) |
| `tui/src/components/editor.ts` | +1/−1 | `renderedVisibleLineCount` `private` → `protected` | usado pela caixa do editor | A |
| `tui/src/components/truncated-text.ts` | +17/−7 | ver seção 1 | — | A |
| `tui/CHANGELOG.md` | +2/−1 | ver seção 1 | — | A |
| `tui/test/autocomplete-skill-slash.test.ts` | +11 | o grupo preserva a busca | — | A |
| `tui/test/truncated-text.test.ts` | +10 | sufixo e padding | — | A |

### 3.8 Testes do coding-agent

Os testes alterados não afrouxam asserções. As trocas são traduções PT → EN,
`showStatus` → `showNotice` e `print(...)` → comando como escrito. A única
remoção de comportamento testado é o resumo do pedido no rodapé ocioso
(`footer-width.test.ts`), coerente com a mudança documentada.

| Arquivo | ± | Conteúdo | Classe |
|---|---|---|---|
| `assistant-message.test.ts` | +8/−2 | espera o rótulo `gpt-4o-mini` | B/C (ver rótulo) |
| `bash-renderer.test.ts` | +51 | novo: linhas com código de saída e tempo à direita | A |
| `bash-view.test.ts` | +7/−7 | `echo "$v"`, `exit 1 → tail -n 2`, `skipped`, `Original command` | A |
| `ciel-plans.test.ts` | +27 | `isCompletePlan`, `## 1 —` | A |
| `codemode-renderer.test.ts` | +2/−2 | `1 failure · … 1 earlier call` | A |
| `custom-editor-status.test.ts` | +38/−1 | caixa e mouse | A |
| `footer-width.test.ts` | +36/−6 | rodapé só durante a execução, notificação | A |
| `guardian-loop.test.ts` | +63 | novo: detector de loop | A |
| `interactive-mode-status.test.ts` | +42/−4 | `showNotice`, `[Skills] … on demand` | A |
| `interactive-tui.test.ts` | +13/−13 | `showNotice` | A |
| `live-run.test.ts` | +34/−11 | estados em EN, loop de raciocínio | A |
| `request-metrics.test.ts` | +60/−2 | `requestProgress`, chamadas aninhadas | A |
| `suite/agent-session-analysis-hint.test.ts` | +41 | novo: seção `ciel-analysis-tools` | D (acompanha o item 5 de `agent-session.ts`) |
| `suite/agent-session-find-recovery.test.ts` | +79 | novo: orientação de `find` vazio | A |
| `suite/agent-session-guardian.test.ts` | +267 | novo: sinais do guardião | A |
| `suite/agent-session-modes.test.ts` | +3/−3 | `Tasks: 1/2`, `No tasks`, `Completed` | A |
| `suite/agent-session-plan-save.test.ts` | +119 | novo: salvamento automático, sem duplicar, erro e `--no-session` | A |
| `suite/regressions/8611-…` | +2/−2 | `showNotice` | A |
| `tool-execution-component.test.ts` | +11/−11 | estados `✓/Running/Error`, números `en-US` | A |
| `tool-group.test.ts` | +103/−7 | `Read (N)`, dica, margem, mouse, linhas `ls/grep/find` | A |
| `user-message.test.ts` | +1 | rótulo `You` | A |

### 3.9 Documentação e scripts

| Arquivo | ± | Conteúdo | Classe |
|---|---|---|---|
| `CHANGELOG.md` | +3 | salvamento automático de planos | A |
| `README.md` | +11/−6 | `/plano salvar [nome]`, salvamento automático, `on demand` | A; **C**: cita `## Fase 1` como gatilho, mas o prompt agora gera `## 1 — …` |
| `docs/ciel.md` | +25/−10 | rodapé durante a execução, decisão de inglês, salvamento automático, Bash como escrito | A |
| `packages/coding-agent/CHANGELOG.md` | +11/−2 | guardião, `find`, layout, inglês, fundo de sucesso, rodapé | A; **C**: "The `Ciel` answer label" contradiz o código |
| `plan/ciel-tui-identidade-visual.md` | +59/−3 | exemplos em PT e "controles locais em português" | **C** |
| `scripts/ciel-readers.mjs` | +105 | teste ponta a ponta dos leitores Go (`CIEL_GO_READERS=1`) | D |
| `scripts/ciel-smoke.mjs` | +9/−1 | salvamento automático no print e `/plano` via RPC | A |
| `scripts/ciel-tool-selection.mjs` | +104 | reproduz o guardião sobre exports reais (requer `dist/`) | A |

---

## 4. Decisões

| # | Item | Decisão |
|---|---|---|
| 1 | Rótulo da resposta (`assistant-message.ts`) | **`APP_TITLE` (`Ciel`)** acima da resposta; o ID do modelo fica só na barra de status, abaixo do editor |
| 2 | Leitores Go `ciel_history`/`ciel_metrics` | **Manter** o código Go integralmente: é o teste de injeção dinâmica de ferramentas, no modelo dos host tools do `oh-my-pi/sdk`. Continua aberto, no lado TS, o `execFileSync` executado na importação de `ciel-readers.ts` |
| 3 | Seção `ciel-analysis-tools` | **Manter**: faz parte do mesmo teste de injeção dinâmica de prompt |
| 4 | `edit-diff.ts` acumulando todos os erros | **Manter**: usado pelo guardião; documentado no CHANGELOG do coding-agent |
| 5 | Tradução fixa das descrições do Recall | **Removida** em `recuperacao/0b402e296`; a descrição vem do servidor MCP |

## 5. Estado-alvo proposto

| Grupo | Ação |
|---|---|
| Classe A (≈ 90 arquivos) | reaplicar o conteúdo de `0b402e296` |
| Classe B (patch não commitado) | descartar o código e reaproveitar o teste de replay do Bash |
| Classe C | corrigir `plan/ciel-tui-identidade-visual.md`, o exemplo `## Fase 1` do README e a linha do CHANGELOG conforme a decisão 1 |
| Classe D | aplicar conforme as decisões 2–5 |
| Proteções G1–G3 | Tasks 3–5 do plano |

Como o estado-alvo de A é idêntico a `0b402e296`, a recuperação mais simples é
partir de `0b402e296` (ou de `protecao/antes-07496860a`) e aplicar só as
correções C/D, em vez de reaplicar 90 arquivos hunk a hunk sobre `07496860a`.
