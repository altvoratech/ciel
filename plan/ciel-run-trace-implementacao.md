# Trace de runs: plano de implementação

> **Para agentes:** use superpowers:subagent-driven-development ou superpowers:executing-plans, tarefa por tarefa. Passos em checkbox (`- [ ]`).

**Objetivo:** gravar, em toda sessão, as métricas de cada requisição ao provedor e um resumo por run, e mostrá-las com `/ciel trace` e `npm run trace`.

**Arquitetura:** um acumulador puro (`RunTrace`) recebe ganchos do provedor e eventos do agente pelo `AgentSession`. Ele escreve registros num arquivo ao lado da sessão e devolve um resumo que o `AgentSession` grava como entrada oculta `ciel-run-trace`.

**Stack:** TypeScript (modo strip-only do Node), Vitest, harness de `test/suite/` com o provedor falso.

**Spec:** [ciel-run-trace.md](ciel-run-trace.md)

## Restrições globais

- Código no runtime da sessão, sem extensão (`AGENTS.md`).
- Só sintaxe TypeScript apagável; sem `any`; sem `in` para distinguir membros de união (registros têm `type`).
- O trace nunca lança nem atrasa o run: falha de gravação é contada e avisada uma vez em `stderr`.
- `CIEL_STALL_WARN_MS` (padrão `45000`; `0` desliga) e `CIEL_TRACE_PAYLOAD=1`.
- Nomes fixos: entrada `ciel-run-trace`; arquivos `<sessão>.trace.ndjson` e `<sessão>.payload.ndjson`, onde `<sessão>` é o caminho do arquivo da sessão sem `.jsonl`.
- Testes no pacote: `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run <arquivo>` a partir de `packages/coding-agent`.
- Sem commits: o `AGENTS.md` só permite commit quando o usuário pede. Ao fim de cada tarefa, rodar `npm run check` na raiz.

## Foco da revisão

1. Gravação falhando (diretório sem permissão): o run termina normalmente e a entrada `ciel-run-trace` é gravada. Teste na Tarefa 2.
2. Run abortado no meio do stream: a requisição aberta fecha com `stopReason: "aborted"` e o resumo é gravado. Teste na Tarefa 3.
3. Erro do provedor sem nenhum pedaço: `ttfbMs: null`, erro no resumo, nenhum travamento abaixo do limite. Teste na Tarefa 1.
4. A entrada `ciel-run-trace` não chega ao modelo nem altera `request-metrics`. Teste na Tarefa 3.
5. Sessão em memória: nenhum arquivo é criado; o resumo vai só para a sessão. Teste na Tarefa 2.

---

### Tarefa 1: acumulador `RunTrace` e métricas de raciocínio

**Arquivos:**
- Criar: `packages/coding-agent/src/core/diagnostics/run-trace.ts`
- Teste: `packages/coding-agent/test/run-trace.test.ts`

**Interfaces produzidas:**

```ts
export interface ThinkingMetrics { thinkingChars: number; textChars: number; selfInterruptions: number; restatesUser: boolean }
export function thinkingMetrics(content: AssistantMessage["content"]): ThinkingMetrics

export interface RunSummary {
	run: string; model: string; durationMs: number; turns: number; requests: number; retries: number; errors: string[];
	ttfbMs: { max: number; avg: number }; maxGapMs: number; stalls: number;
	tools: number; childCalls: number; toolErrors: number; toolMaxMs: number;
	thinkingChars: number; maxThinkingChars: number; selfInterruptions: number; restatesUser: number;
}

export type RunTraceRecord = { ts: string; run: string } & (
	| { type: "run_start"; model: string }
	| { type: "request_start"; n: number; turn: number; model: string }
	| { type: "request_end"; n: number; turn: number; status?: number; ttfbMs: number | null; durationMs: number; chunks: number; maxGapMs: number; stopReason: string; error?: string } & Partial<ThinkingMetrics>
	| { type: "http_error"; n: number; status: number }
	| { type: "stall"; n: number; idleMs: number; phase: "before-first-chunk" | "mid-stream" }
	| { type: "tool"; name: string; toolCallId: string; parentToolCallId?: string; ms: number; isError: boolean }
	| ({ type: "run_summary" } & RunSummary)
);

export interface RunTraceOptions { write: (record: RunTraceRecord) => void; now?: () => number; stallWarnMs?: number; newId?: () => string }

export class RunTrace {
	constructor(options: RunTraceOptions)
	startRun(model: string): void
	turn(): void
	requestStart(model: string): void      // fecha a aberta como "superseded"
	response(status: number): void         // status >= 400 grava http_error
	chunk(): void
	requestEnd(message: AssistantMessage): void
	toolStart(toolCallId: string, name: string): void
	toolEnd(toolCallId: string, name: string, isError: boolean, parentToolCallId?: string): void
	endRun(): RunSummary | undefined       // fecha a aberta como "aborted"; undefined sem run
	describe(): string                     // texto de /ciel trace
}

export function formatTraceRecord(record: RunTraceRecord): string   // uma linha para npm run trace
```

Regras que os testes fixam:
- `thinkingMetrics`: soma `thinking` dos blocos `thinking` e `text` dos blocos `text`; autointerrupções = ocorrências de `/\b(wait|hmm|actually|hold on)\b/gi` no raciocínio; `restatesUser` = raciocínio casa `/^\s*(the user|user)\s+(asks|asked|said|says|confirms|is asking|is|wants|mentioned|just)\b/i`.
- TTFB = primeiro `chunk()` − `requestStart`; maior intervalo = maior diferença entre pedaços consecutivos.
- Travamento: em `chunk()` e `requestEnd`, se `stallWarnMs > 0` e (agora − último pedaço, ou o início se não houve pedaço) ≥ `stallWarnMs`, grava `stall` e incrementa `stalls`.
- Retry: requisição com `stopReason` `error`, `superseded` ou com `error`, seguida de outra no mesmo run.
- `error` no `request_end` vem de `message.errorMessage` cortado em 160 caracteres.

- [ ] **Passo 1: testes que falham** em `test/run-trace.test.ts`, com relógio falso (`now` incrementado à mão) e `write` acumulando num array:
  - `thinkingMetrics conta raciocínio, autointerrupções e recontagem`: conteúdo `[fauxThinking("The user asks X. Wait, hmm."), fauxText("ok")]` → `{ thinkingChars: 27, textChars: 2, selfInterruptions: 2, restatesUser: true }`.
  - `mede TTFB e maior intervalo`: start em 0, pedaços em 100, 150, 400, end em 450 → `request_end` com `ttfbMs: 100`, `maxGapMs: 250`, `chunks: 3`.
  - `requisição nova fecha a aberta como superseded e conta retry`: dois `requestStart` seguidos e um `requestEnd` → resumo `requests: 2`, `retries: 1`.
  - `erro sem pedaços`: `requestStart` em 0, `requestEnd` em 10 com `stopReason: "error"`, `errorMessage: "boom"` → `ttfbMs: null`, `errors: ["boom"]`, `stalls: 0`.
  - `travamento grava stall`: `stallWarnMs: 1000`, pedaço em 100, próximo em 1200 → um `stall` com `idleMs: 1100`, `phase: "mid-stream"`; com `stallWarnMs: 0` nenhum.
  - `endRun fecha a requisição aberta como aborted` e devolve o resumo; segunda chamada devolve `undefined`.
  - `ferramentas`: duas `toolEnd`, uma filha e uma com erro → `tools: 2`, `childCalls: 1`, `toolErrors: 1`.
  - `formatTraceRecord` de um `request_end` contém `#1`, `ttfb 100ms` e `gap 250ms`.
- [ ] **Passo 2:** rodar `test/run-trace.test.ts` e ver falhar (módulo inexistente).
- [ ] **Passo 3:** implementar `run-trace.ts` com as assinaturas acima. `newId` padrão: `randomUUID` de `node:crypto`. Duração das ferramentas pelo relógio injetado.
- [ ] **Passo 4:** rodar o teste e ver passar; `npm run check` na raiz.

---

### Tarefa 2: arquivo ao lado da sessão

**Arquivos:**
- Modificar: `packages/coding-agent/src/core/diagnostics/run-trace.ts`
- Teste: `packages/coding-agent/test/run-trace.test.ts`

**Interfaces produzidas:**

```ts
export interface TraceFile { write(record: RunTraceRecord): void; writePayload(n: number, payload: unknown): void; flush(): Promise<void> }
export function createTraceFile(sessionFile: () => string | undefined): TraceFile
```

- Caminho calculado a cada gravação a partir de `sessionFile()`, para seguir trocas de sessão (`/new`, fork, resume). `undefined` → não grava.
- Gravação assíncrona em fila (`mkdir` + `appendFile`, modo `0o600`); erro é contado e avisado uma vez por arquivo em `stderr`; nunca rejeita.
- `writePayload` só grava com `process.env.CIEL_TRACE_PAYLOAD === "1"`, uma linha `{ n, payload }`.

- [ ] **Passo 1: testes que falham:**
  - `grava ao lado da sessão`: `sessionFile` = `<tmp>/s.jsonl`; após `write` e `flush`, `<tmp>/s.trace.ndjson` tem uma linha JSON com o registro.
  - `sessão em memória não cria arquivo`: `sessionFile` devolve `undefined`; após `flush` o diretório temporário continua vazio.
  - `falha de gravação não lança`: `sessionFile` aponta para dentro de um arquivo comum (`<tmp>/arquivo/s.jsonl`); `flush()` resolve e `stderr` (espiado com `vi.spyOn(process.stderr, "write")`, filtrando pela mensagem) recebe um aviso uma vez em duas gravações.
  - `payload só com CIEL_TRACE_PAYLOAD=1` (`vi.stubEnv`).
- [ ] **Passo 2:** ver falhar.
- [ ] **Passo 3:** implementar `createTraceFile`.
- [ ] **Passo 4:** ver passar; `npm run check`.

---

### Tarefa 3: integração no `AgentSession`, `/ciel trace` e remoção do `flow-log`

**Arquivos:**
- Modificar: `packages/coding-agent/src/core/session/agent-session.ts`, `packages/coding-agent/src/core/governance/governance.ts`, `packages/coding-agent/src/core/session/modes/ciel-mode.ts` (texto de uso), `packages/coding-agent/src/core/terminal/slash-commands.ts` (`argumentHint` de `ciel`), `package.json` da raiz
- Remover: `packages/coding-agent/src/core/flow-log.ts`, `scripts/ciel-flow-log.ts`
- Teste: `packages/coding-agent/test/suite/agent-session-run-trace.test.ts`

**Interfaces consumidas:** `RunTrace`, `createTraceFile` (Tarefas 1 e 2).

Integração:
- Construtor: `this._traceFile = createTraceFile(() => this.sessionManager.getSessionFile())` e `this._trace = new RunTrace({ write: (r) => this._traceFile.write(r), stallWarnMs: Number(process.env.CIEL_STALL_WARN_MS ?? 45_000) })`.
- Em `_installAgentToolHooks`: guardar `agent.onPayload`/`agent.onResponse` originais e substituí-los. O novo `onPayload` chama o original, usa o payload final (`resultado ?? payload`), chama `requestStart(\`${model.provider}/${model.id}\`)` e `writePayload`. O novo `onResponse` chama `response(status)` e depois o original.
- Em `_handleAgentEvent`: `agent_start` → `startRun(modelo atual)`; `turn_start` → `turn()`; `message_update` do assistente → `chunk()`; `message_end` do assistente → `requestEnd`; `tool_execution_start/end` → `toolStart/toolEnd` (com `parentToolCallId` quando o evento o tiver); `agent_end` → `endRun()` e, se houver resumo, `appendCustomEntry("ciel-run-trace", resumo)` + `_emit({ type: "entry_appended", entry })`, como no callback da `Governance`.
- `dispose`/encerramento: `await this._traceFile.flush()` onde o encerramento da sessão já aguarda outras gravações.
- `/ciel trace`: no tratamento de comandos, ao lado de `mudancas`, emitir `ciel_status` com `this._trace.describe()` (e `notify` no TUI, como `/plano`).
- Apagar as três chamadas `flowLog` e o import em `agent-session.ts`, a chamada e o import em `governance.ts`, os dois arquivos e o script `dev:log` (manter `dev`).

- [ ] **Passo 1: testes que falham** (harness + provedor falso):
  - `grava ciel-run-trace ao fim do run`: resposta `fauxAssistantMessage([fauxThinking("Wait, check."), fauxText("ok")])` → uma entrada custom `ciel-run-trace` com `requests: 1`, `turns: 1`, `thinkingChars: 12`, `selfInterruptions: 1`.
  - `conta ferramentas e turnos`: uma chamada de ferramenta e depois texto → `requests: 2`, `tools: 1`, `turns: 2`.
  - `run abortado ainda gera resumo`: abortar durante a resposta (padrão de `agent-session-queue.test.ts`) → resumo com o último `request_end` em `stopReason: "aborted"` no arquivo.
  - `a entrada não chega ao modelo`: no segundo prompt, o payload recebido (via `onPayload` de uma extensão de teste) não contém `ciel-run-trace`.
  - `sessão em arquivo grava o detalhe`: `sessionManager: SessionManager.create(tempDir, join(tempDir, "sessions"))` → `<sessão>.trace.ndjson` tem `run_start`, `request_start`, `request_end` e `run_summary`, nessa ordem.
  - `/ciel trace` emite `ciel_status` contendo `requisições`.
- [ ] **Passo 2:** ver falhar.
- [ ] **Passo 3:** implementar a integração e as remoções.
- [ ] **Passo 4:** ver passar; rodar também `test/suite/agent-session-guardian.test.ts`, `test/request-metrics.test.ts` e `test/live-run.test.ts`; `npm run check`.

---

### Tarefa 4: leitor `npm run trace`

**Arquivos:**
- Criar: `scripts/ciel-trace.ts`
- Modificar: `package.json` da raiz (`"trace": "node scripts/ciel-trace.ts"`)

**Interfaces consumidas:** `formatTraceRecord`, `RunTraceRecord` (Tarefa 1); `getDefaultSessionDir`, `findMostRecentSession` (`core/session/session-manager.ts`); `getAgentDir` (`config.ts`).

Uso: `npm run trace -- [--follow] [--run <id>] [--json] [arquivo de sessão ou .trace.ndjson]`. Sem arquivo: a sessão mais recente do diretório atual. Imprime uma linha por registro com `formatTraceRecord`; `--json` imprime as linhas cruas; `--follow` continua lendo a partir do último byte, mantendo uma linha incompleta para a próxima leitura (como `cursor` em `ciel-pi/src/obs/logs.ts`). Linhas inválidas são ignoradas.

- [ ] **Passo 1:** implementar com `parseArgs` de `node:util`.
- [ ] **Passo 2: verificar:** num perfil temporário (`CIEL_CODING_AGENT_DIR=$(mktemp -d)`, o `ENV_AGENT_DIR` de `config.ts`), rodar uma sessão pelo `./scripts/ciel-dev.sh -p "oi"` com o modelo fixture do smoke test e então `npm run trace`. Esperado: linhas `run_start`, `request_start`, `request_end … ttfb …`, `run_summary`.
- [ ] **Passo 3:** `npm run check`.

---

### Tarefa 5: documentação, build e smoke test

**Arquivos:** `README.md`, `docs/ciel.md`, `packages/coding-agent/CHANGELOG.md` (`[Unreleased]` → `### Added` e `### Removed`), `plan/ciel-run-trace.md` (marcar como implementado).

- [ ] **Passo 1:** documentar a entrada `ciel-run-trace`, os arquivos `.trace.ndjson`/`.payload.ndjson`, `CIEL_STALL_WARN_MS`, `CIEL_TRACE_PAYLOAD`, `/ciel trace` e `npm run trace`; registrar a remoção de `npm run dev:log`/`CIEL_FLOW_LOG`. Procurar menções antigas: `rg -n 'flow-log|CIEL_FLOW_LOG|dev:log' README.md docs plan packages/coding-agent/CHANGELOG.md`; esperado: nenhuma fora do CHANGELOG.
- [ ] **Passo 2:** `npm run check` na raiz, sem achados.
- [ ] **Passo 3:** mudança de sessão → `make ciel-offline` e `CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs .artifacts/ciel`; esperado: smoke test completo, sem falhas.
