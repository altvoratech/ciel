# Ciel: consolidar variantes A/B, separar modos e alinhar Go/Rust — Plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: superpowers:subagent-driven-development ou superpowers:executing-plans. Passos usam checkbox (`- [ ]`).

**Objetivo:** manter uma implementação por responsabilidade, com a UX de TUI dos exemplos do Pi sobre as ferramentas do Ciel. Separar Análise, Planejamento e Implementação em comandos diretos. Fazer o Git nativo passar pela política Go e pelo executor.

**Arquitetura:** o TypeScript (`AgentSession`) continua dono de turnos, diálogos e estado do ramo. O Go (`internal/policy`, `cmd/ciel-policy`) decide. O executor (`cmd/ciel-executor` + daemon Rust) executa processos e escrita.

**Stack:** TypeScript (Node strip-only), Go, Rust, vitest, `go test`.

**Spec:** este documento. A auditoria abaixo faz o papel da especificação.

> **Estado:** plano histórico. A implementação está no `CHANGELOG.md` (`Unreleased`). Os checkboxes abaixo registram a decisão e não o estado final. Itens que tratam `question`, `todo`, o plano B, `/todos` e `/ciel tarefas` como trabalho pendente descrevem remoções já feitas.

---

## Contexto e resultado da auditoria (commit bdbb267fd, "GPT Atlas")

### 1. Remoções no commit: nenhuma perda acidental
As 98 linhas removidas foram conferidas uma a uma. Todas são refatorações com comportamento equivalente:
- `agent-session-runtime.ts`: `session_before_switch` continua emitido. Só foi acrescentado `confirmSessionChange` depois dele.
- `agent-session.ts`:
  - O bloco de salvar modo virou `_requireIdleForModeChange` + `_saveCielPreference`. O antigo `added = mode==="build" ? [] : listers` equivale ao novo, porque `restore` zera `listers` em build.
  - As ações adiadas de `_emitAgentSettled` continuam executadas, agora depois de uma recarga opcional.
  - `_prepareRun` virou `_prepareRun` + `_prepareMessages`.
  - `[askQuestion, tasklist]` virou `_conversationTools`.
- `ciel-delegate.ts`: os limites de 16 chamadas, `maxTurns` e `maxOutputTokens` continuam valendo para `ciel_delegate`. Só são ignorados quando há `specialist` (subagent).
- `sdk.ts`: o registro de `ciel_delegate` virou um laço que também registra `subagent`.
- `conversation.ts`: `branchTasks` foi generalizado para `branchList`.

**Conclusão:** nada precisa ser restaurado.

### 2. Teste A/B: não houve medição
O commit só deixou as variantes lado a lado, com testes funcionais de cada uma. Nenhum script compara as duas.

Pela análise de código, as ferramentas do Ciel vencem em segurança e integração:
- Política Go, inclusive contra chamadas forjadas.
- Estado no ramo JSONL.
- Funcionamento em RPC e impressão.
- Métricas.
- Orçamento do `ciel_delegate`.

As variantes B e os exemplos vencem em fluidez de TUI:
- `question`: editor inline, descrições, abort e teclas configuráveis.
- Planejamento B: `[DONE:n]`, passos restantes após compactação e widget.
- `subagent`: cadeia, especialistas e fluxos prontos.

Lacunas que nem A nem B cobrem, todas presentes nos exemplos do Pi:
- Várias perguntas em abas (questionnaire).
- Renderers de pergunta: opções na chamada, "(escrita)" ou "n. rótulo" no resultado, "Cancelada".
- Contagem n/m no rodapé e cartões "Plano"/"Plano concluído".
- Refinamento do plano em editor multilinha.
- Subagent: prévia recolhida de tarefas e cadeia, ferramentas com argumentos por filho, Markdown por filho, linha "Total" de uso, detalhe de falha.
- `ciel_plan_complete` não é consumido por nenhum cliente.
- A métrica não conhece `reload_runtime`.

**Decisão do usuário:**
- Unificar: `ask_question` absorve `question`, `tasklist` absorve `todo`, e o Planejamento passa a ser único (A + rastreamento de B).
- Manter `subagent` e `ciel_delegate`, cada um com seu papel.
- Criar comandos diretos de modo.
- Passar o Git pela política Go e pelo executor.

### 3. Go/Rust: defeitos encontrados
- `git-merge-and-resolve.ts` executa `git fetch` e `git merge` direto no Node (`execFile`), sem `Governance.check` nem executor. Também roda com hooks, fsmonitor e prompts de SSH ativos.
- `git-checkpoint.ts`:
  - Lê pelo `execFile` e restaura com `fs`, sem política.
  - Falha se o diretório foi removido (`realpath(dirname)`).
  - Descarta a captura em silêncio.
  - `offer()` não pode ser abortado.
  - Só funciona na raiz do repositório.
- `protected-paths` (Go):
  - Só cobre `write` e `edit`. Escapam redirecionamento do Bash, `cp`, `mv`, `sed -i` e escrita MCP.
  - `strings.Contains(part, ".env")` casa `foo.envelope.ts` e `.env.example`.
  - É sensível a maiúsculas.
- `permission-gate` (Go):
  - Qualquer argumento contendo `777` dispara: `chmod 644 a777.txt`, `chown 1777:1777`.
  - Não pega `chmod a+rwx`/`o+w`, `install -m 777`, `mkdir -m 777`.
- A chave de decisão usa `Cwd`. Uma recusa no pai não vale para o mesmo comando repetido pelo subagent em outro `cwd`.

**Verificado e correto:** um worker de subagent não escreve com o pai em Análise ou Planejamento, porque o modo do pai governa (`governance.ts:318`).

## Restrições globais
- Seguir `AGENTS.md`:
  - Sem `any`, sem `in` para distinguir uniões, sem imports inline, só TS apagável.
  - Teclas em `APP_KEYBINDINGS`.
  - Testes com perfil temporário e harness `test/suite/harness.ts` + provedor faux.
- Não preservar compatibilidade de sessões antigas com `planB` e `todo`. Um registro desconhecido nunca concede escrita: falha fechada, cai em `ask`.
- Cada mudança atualiza `README.md`, `docs/ciel.md`, `packages/coding-agent/CHANGELOG.md` (`## [Unreleased]`), `contracts/README.md` e `plan/` (memória: docs sempre atualizados).
- Primeiro passo da execução: copiar este plano para `plan/2026-12-18-consolidar-variantes.md`.
- Depois de cada tarefa: `npm run check` na raiz (saída completa). Commits só se o usuário pedir, com caminhos explícitos.

## Foco de revisão (entradas que nenhum teste antigo cobre)
1. Sessão com plano aprovado, compactada e retomada deve continuar contando `[DONE:n]` e injetando os passos restantes. Teste na Tarefa 6.
2. `echo x > .env` no Bash com `CIEL_PROTECTED_PATHS=1` deve ser negado. Teste na Tarefa 1.
3. Abortar (Esc) durante o diálogo de checkpoint ou de merge deve liberar a sessão sem processo `git` órfão. Testes nas Tarefas 2 e 3.
4. `/plan` digitado com a sessão ocupada deve dar erro "ociosa", sem fila. Teste na Tarefa 7.
5. `ask_question` em RPC headless com várias perguntas deve recusar com motivo claro, não travar. Teste na Tarefa 4.

---

### Task 1: Política Go — caminhos protegidos e permission-gate

**Arquivos:** `internal/policy/policy.go`, `internal/policy/shell.go`, `internal/policy/project.go` (helper), `internal/policy/variants_test.go`.

**Interfaces:**
- Produz `func protectedPath(path string) bool`, chamado dentro de `(*inspection).write` e `(*inspection).remove`.
- Regra de `protectedPath`, aplicada a cada componente do caminho em minúsculas:
  - `== ".git"`, `== "node_modules"`, `== ".env"` ou `== ".envrc"`.
  - `HasPrefix(".env.")`, exceto `.env.example` e `.env.sample`.
- `protectedPath` vale para o caminho informado e para o canônico.

- [ ] Escrever testes falhando:
  - Em `TestProtectedPaths`, cobrir pelo Bash `echo x > .env`, `cp a .git/config`, `mv a node_modules/x`, `sed -i s/a/b/ .env.local` e `tee .ENV`.
  - Em `TestProtectedPaths`, MCP `write_file` em `.env`: tudo `Deny` com regra `protected-paths`.
  - `foo.envelope.ts`, `.env.example` e `environment.ts` permitidos.
  - Em `TestPermissionGate`, `Ask` para `chmod 777 x`, `chmod 0777 x`, `chmod a+rwx x`, `chmod o+w x`, `install -m 777 a b` e `mkdir -m 777 d`.
  - Em `TestPermissionGate`, sem `Ask` para `chmod 644 a777.txt` e `chown 1777:1777 f`.
  - Em `TestDelegatedProject`, uma recusa registrada com `ProjectCwd` vale para o mesmo comando em outro `Cwd`.
- [ ] Rodar `go test ./internal/policy`: FAIL.
- [ ] Implementar. Mover o bloco de `policy.go:119-132` para `write`/`remove`, para cobrir todas as origens. Para o modo do permission-gate, usar a regex `^(0?[0-7]?777|[ugoa]*[+=][rwx]*w[rwx]*)$`, testada contra o primeiro posicional de `chmod`, e o valor de `-m` em `install`/`mkdir`. Remover `chown` do gate. Na chave de decisão (`policy.go:186`), usar `ProjectCwd` quando presente.
- [ ] `go test ./internal/policy ./internal/metrics` e `make check`: PASS.

### Task 2: Merge Git pela política e pelo executor

**Arquivos:** `packages/coding-agent/src/core/git/git-merge-and-resolve.ts`, `src/core/session/agent-session.ts` (`_reviewGitMerge`), `test/git-merge-and-resolve.test.ts`.

**Interfaces:**
- Consome `Executor.run(argv, cwd, env, output, signal?)` (`executor.ts:167`).
- Consome `Governance.check` via `this._beforeToolCall`, com uma chamada sintética `{ name: "bash", args: { command } }`, como o Bash nativo.
- Produz `mergeAndResolve(cwd: string, ui: ExtensionUIContext, git: GitRunner, signal: AbortSignal): Promise<string | undefined>`.
- `type GitRunner = { read(args: string[], signal: AbortSignal): Promise<string>; change(command: string, args: string[], signal: AbortSignal): Promise<number> }`.
- `read` usa os mesmos `-c core.fsmonitor=false -c core.hooksPath=/dev/null` e o env mínimo de `changes.ts:inventory`.
- `change` passa antes pela política: um bloqueio lança erro com o motivo. Adiciona `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` e `GIT_TERMINAL_PROMPT=0`.

- [ ] Testes falhando:
  - fetch e merge chamam a política. Uma recusa da política impede o `git`.
  - Merge com fast-forward possível usa `--ff-only`, sem commit de merge.
  - Abortar depois de iniciado o merge não mata o processo. Em falha, roda `git merge --abort`.
  - Não sobra nenhum `execFile` no módulo (o teste usa um `GitRunner` falso).
- [ ] Rodar: `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/git-merge-and-resolve.test.ts`. Esperado: FAIL.
- [ ] Implementar. `_reviewGitMerge` cria o `GitRunner` a partir de `this._executor` e de `_beforeToolCall`.
- [ ] Rodar de novo, mais `test/suite/native-session-controls.test.ts`: PASS.

### Task 3: Checkpoint Git pelo executor, com correções

**Arquivos:** `src/core/git/git-checkpoint.ts`, `src/core/session/agent-session.ts` (`offerGitCheckpoint`, captura em `message_end`), `test/git-checkpoint.test.ts`.

**Interfaces:**
- `GitCheckpoints.capture(cwd, entryId, git: GitRunner, signal)`.
- `GitCheckpoints.offer(cwd, entryId, ui, git: GitRunner, write: (path: string, content: Buffer, mode: number) => Promise<void>, signal)`.
- `write` passa por `Governance.check` com `tool: "write"` e grava pelo executor (o executor cria o diretório pai).

- [ ] Testes falhando:
  - Restaurar um arquivo cujo diretório foi removido (`rm -r dir`) recria diretório e conteúdo.
  - Uma captura impossível (arquivo > 16 MiB) gera `notify` de aviso, não silêncio.
  - `abort()` durante o diálogo de `offer` encerra sem mais diálogos.
  - `cwd` em subdiretório usa a raiz do `rev-parse --show-toplevel`.
  - Uma recusa da política para um caminho o pula e informa.
- [ ] Rodar o arquivo de teste: FAIL.
- [ ] Implementar. `offerGitCheckpoint` define `_gitOperation` para que `abort()`/`dispose()` cancelem.
- [ ] Rodar `test/git-checkpoint.test.ts` e `test/suite/agent-session-runtime.test.ts`: PASS.

### Task 4: Pergunta única — `ask_question` absorve `question`

**Arquivos:**
- Modificar `src/core/tools/ask-question.ts`, `src/core/tools/renderers/conversation.ts` e `src/core/session/agent-session.ts` (`_conversationTools`).
- Remover `src/core/tools/question.ts`.
- Testes: `test/suite/native-runtime-tools.test.ts` (trocar os casos de `question`) e o teste existente de `ask_question`.

**Interfaces:**
- O schema de `ask_question` passa a aceitar `question` + `options?: Array<{ label: string (1..120); description?: string (≤200) }>` (2..8).
- Ou, em alternativa, `questions: Array<{ id: string; question; options?; allowOther?: boolean }>` (2..5). Exatamente uma das duas formas; erro "Use question ou questions." caso contrário.
- Resultado para uma pergunta: `details: { answered: boolean; answer?: string; index?: number; wasCustom?: boolean }`. Para várias: `{ answers: Array<{ id; answer?; index?; wasCustom? }> }`.

- [ ] Testes falhando:
  - Descrição exibida na TUI.
  - "Escrever outra resposta" abre o editor inline.
  - Abas com revisão e o aviso "Sem resposta".
  - Abort.
  - RPC interativo usa `select`+`input` em sequência.
  - RPC headless com `questions` é recusado com motivo.
  - `renderCall` mostra a pergunta e as opções numeradas. `renderResult` mostra "n. rótulo", "(escrita) texto" ou "Cancelada".
  - `question` não existe mais no registro.
- [ ] Rodar os dois arquivos: FAIL.
- [ ] Implementar:
  - Mover o componente inline de `question.ts:58-113`.
  - As abas seguem `examples/extensions/questionnaire.ts:108-366`, com teclas de `keys.matches("tui.select.*")`.
- [ ] Remover `question` de `contracts/README.md`, de `docs/ciel.md` e do exemplo `--tools -ask_question,+question`.
- [ ] Rodar: PASS.

### Task 5: Lista única — `tasklist` absorve `todo`

**Arquivos:**
- Modificar `src/core/tools/conversation.ts` (remover `todosSchema`, `storedTodos`, `branchTodos`) e `src/core/tools/renderers/conversation.ts` (remover `formatTodos`/`showTodos`, manter o overlay com rolagem para tarefas).
- Modificar `src/core/session/agent-session.ts`, `src/core/session/modes/ciel-mode.ts` (`readerNames`) e `src/core/terminal/slash-commands.ts`.
- Modificar `internal/policy/policy.go` e `policy_test.go`, `internal/metrics/events.go`.
- Remover `src/core/tools/todo.ts` e `test/suite/native-todo.test.ts`.
- Testes: os de `tasklist` existentes, mais um novo `test/suite/tasklist-panel.test.ts`.

**Interfaces:**
- `/tarefas` substitui `/todos` e `/ciel tarefas`, com um único handler:
  - Na TUI, abre o overlay de `branchTasks` com Tree de status, rolagem e PageUp/PageDown.
  - Em impressão ou RPC, publica `formatTasks`.
- `renderCall` de `tasklist` mostra a contagem e o primeiro item `in_progress`.

- [ ] Testes falhando:
  - `/tarefas` abre o painel e fecha com a tecla configurada.
  - Impressão publica o resumo.
  - `todo` não registrado.
  - Go `TestModes` sem `todo`.
- [ ] Implementar e remover. `/todos` e `/ciel tarefas` saem; confirmado com o usuário ao escolher "Unificar".
- [ ] `npm run check`, `go test ./internal/...` e os testes: PASS.

### Task 6: Planejamento único (A + rastreamento de B)

**Arquivos:**
- Modificar `src/core/session/modes/plan-mode.ts` (classe `PlanMode` → `PlanTracker`), `src/core/session/modes/ciel-mode.ts` (`planB` → `plan?: PlanTracker`, sem `previous`), `src/core/session/agent-session.ts`, `src/modes/interactive/interactive-mode.ts` (`/plano executar`, cartões) e `src/modes/print-mode.ts`.
- Modificar `prompts/modes/plan.md`. Remover `prompts/modes/plan-b.md`.
- Testes: `test/suite/native-plan-mode.test.ts` → renomear para `plan-tracking.test.ts`; `test/suite/agent-session-plan-save.test.ts`.

**Interfaces:**
- `plan.md` mantém o documento Markdown de A e exige uma seção final `Plano:` com lista plana numerada, passos em uma linha cada.
- No fim de uma resposta em Planejamento, nesta ordem:
  1. `_saveCompletedPlan` (biblioteca).
  2. `extractPlanSteps` → entrada `ciel-plan-steps`.
  3. No TUI/RPC interativo, `ui.select` com "Continuar em Planejamento" / "Refinar" / "Executar". Refinar usa `ui.editor`.
- `/plano executar` e a opção "Executar" usam o mesmo `RunTrigger { messageType: "executePlan" }`. Gravam `{ mode: "build", steps }` e voltam a Implementação. A confirmação de `/plano executar` continua.
- `/plano status` mostra `PlanTracker.lines()`.
- O rodapé mostra `modo: Implementação · plano 2/5` enquanto há passos.
- `ciel_plan_complete` vira:
  - na TUI, cartão "Plano concluído" com a lista;
  - em impressão, uma linha.

- [ ] Testes falhando:
  - Uma resposta grava na biblioteca e extrai os passos.
  - `[DONE:n]` é contado depois de compactar e retomar (foco 1).
  - O rodapé mostra n/m.
  - O cartão de conclusão é renderizado.
  - Refinar usa o editor.
  - Um registro antigo `{mode:"plan", planB:"ask"}` restaura em Planejamento sem rastreamento e nunca concede escrita.
- [ ] Implementar. Reaproveitar `extractPlanSteps`, `publicLines`, `observe` e a injeção `ciel-plan-remaining` (`agent-session.ts:1118`).
- [ ] Rodar os testes e `test/suite/agent-session-modes.test.ts`: PASS.

### Task 7: Comandos diretos de modo

**Arquivos:** `src/core/terminal/slash-commands.ts`, `src/core/session/agent-session.ts` (`_tryExecuteExtensionCommand`, `_throwIfExtensionCommand`), `src/core/session/modes/ciel-mode.ts`, `test/suite/agent-session-modes.test.ts`.

**Interfaces:**
- `BUILTIN_SLASH_COMMANDS` ganha:
  - `{ name: "analise", description: "Mudar para Análise (somente leitura)" }`
  - `{ name: "plan", description: "Mudar para Planejamento" }`
  - `{ name: "build", description: "Mudar para Implementação" }`
- Os três chamam `this._ciel.command("modo <x>", …)` pelo mesmo caminho de `/ciel modo` (idle, listers, entrada `ciel-modo`) e emitem `ciel_status`.
- `/ciel modo` continua existindo, porque o servidor web Go (`internal/server/web.go:244`) o usa.
- `parsePlanCommand` é removido. Status e execução ficam em `/plano`.
- `/ciel` ganha `getArgumentCompletions` para `modo analise|plan|build|status`, no padrão de `thinking` (`interactive-mode.ts:937`).

- [ ] Testes falhando:
  - `/analise`, `/plan` e `/build` trocam o modo e gravam `ciel-modo`.
  - Durante streaming, lançam "cannot be queued" (foco 4).
  - Repetir o modo atual não grava nova entrada.
  - Os listers são removidos ao voltar a Implementação.
- [ ] Implementar.
- [ ] Rodar `agent-session-modes`, `footer-width` e `custom-editor-status`: PASS.

### Task 8: Subagent mais fluido na TUI

**Arquivos:** `src/core/tools/renderers/ciel-delegate.ts`, `src/core/delegation/subagent.ts`, `src/core/delegation/ciel-delegate.ts` (`Progress` + `toolCalls`), `internal/metrics/events.go`, `test/suite/native-subagent.test.ts`.

**Interfaces:**
- `Progress` ganha:
  - `toolCalls: Array<{ name: string; summary: string }>` (últimas 5; `summary` = caminho, padrão ou comando truncado em 60 colunas);
  - `usage: { input; output; cacheRead; cacheWrite; cost }`;
  - `error?: string`.
- Renderer recolhido: uma linha por tarefa ou passo da cadeia (`agent · tarefa…`).
- Renderer expandido: Markdown por filho com cabeçalho, ferramentas com resumo e uma linha `Total: ↑in ↓out R W $custo`.
- `toolName` em `events.go` reconhece `reload_runtime`.

- [x] Testes falhando:
  - A prévia recolhida da cadeia.
  - O resumo de ferramenta por filho.
  - A linha Total soma os filhos.
  - A falha mostra a mensagem do filho.
  - Go `TestSpecialistUsage` com `reload_runtime` reconhecido.
- [x] Implementar e rodar: PASS. Revisão: o texto enviado ao modelo mantém só os campos do contrato (`toolCalls`, `usage` e `error` ficam em `details`); testes conferem as chaves exatas nas duas ferramentas.

### Task 9: Medição A/B reproduzível e bateria final

**Arquivos:** `scripts/ciel-investigation.mjs` (+ `.test` do score, se mudar), `scripts/ciel-smoke.mjs`, `Makefile` (lista de `test-integration`), docs.

- [ ] Adicionar a variante `subagent` (scout) a `ciel-investigation.mjs`, ao lado de solo, mapa e `ciel_delegate`, com as mesmas tarefas e métricas. O usuário roda com o próprio modelo; não entra nos testes automáticos.
- [ ] Estender `ciel-smoke.mjs` (fixture de modelo local):
  - `/analise` → `/plan` → `/build`.
  - `ask_question` com descrição via RPC.
  - `/tarefas` em impressão.
  - `CIEL_PROTECTED_PATHS=1` negando `echo x > .env`.
  - `CIEL_PERMISSION_GATE=1` pedindo aprovação para `rm -r`.
- [ ] Incluir `plan-tracking`, `native-subagent`, `native-session-controls`, `native-runtime-tools` e os testes Git em `test-integration`.
- [ ] Atualizar `README.md`, `docs/ciel.md` (modos, Planejamento único, perguntas, tarefas, Git), `contracts/README.md`, `CHANGELOG.md` e `plan/`.

## Verificação ponta a ponta
1. `npm run check` (raiz, saída completa) e `make check`.
2. `go test ./internal/policy ./internal/metrics`.
3. Testes afetados, um por vez, em `packages/coding-agent`, com `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run <arquivo>`.
4. `PATH="$PATH:$HOME/.pi/agent/bin" ./test.sh` (sem e2e).
5. `make build-executor && make ciel-offline && CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs .artifacts/ciel`.
6. Manual no TUI (`./scripts/ciel-dev.sh`, tmux, conforme `.ciel/skills/interactive-testing.md`), em perfil temporário:
   - `/plan`, pedido, Executar, `[DONE:n]` no rodapé e cartão final.
   - `/analise`, `/build`.
   - Pergunta com abas.
   - `/tarefas`.
   - Subagent em cadeia.

## Execução recomendada
Subagent-driven. As tarefas 1–3 (Go/Git) são independentes das 4–8 (TS/TUI), mas as tarefas 6 e 7 tocam os mesmos trechos de `agent-session.ts` e `ciel-mode.ts`: executar 6 antes de 7. Revisão por tarefa reduz o risco de remover código por engano, que é a preocupação central do pedido.
