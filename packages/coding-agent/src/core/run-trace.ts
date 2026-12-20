// Per-run provider timing: time to first chunk, largest gap, retries, stalls and reasoning size.
// Never throws into the run: the writer swallows its own failures.
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";

export interface ThinkingMetrics {
	thinkingChars: number;
	textChars: number;
	selfInterruptions: number;
	restatesUser: boolean;
}

const selfInterruption = /\b(wait|hmm|actually|hold on)\b/gi;
const restatement = /^\s*(the user|user)\s+(asks|asked|said|says|confirms|is asking|is|wants|mentioned|just)\b/i;

export function thinkingMetrics(content: AssistantMessage["content"]): ThinkingMetrics {
	let thinking = "";
	let textChars = 0;
	for (const block of content) {
		if (block.type === "thinking") thinking += block.thinking;
		else if (block.type === "text") textChars += block.text.length;
	}
	return {
		thinkingChars: thinking.length,
		textChars,
		selfInterruptions: thinking.match(selfInterruption)?.length ?? 0,
		restatesUser: restatement.test(thinking),
	};
}

const documents = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
const checkRunner =
	/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+|exec\s+)?(?!(?:run|exec|install|i|ci|add|remove|update|publish|init|view|ls|list)\b)\S|npx\s|node\s|deno\s+(?:test|check|lint|run)\b|python3?\s|pytest\b|tox\b|uv\s+run\s|ruff\b|mypy\b|tsc\b|vitest\b|jest\b|eslint\b|biome\b|make\b|go\s+(?:test|build|vet|run)\b|cargo\s+(?:test|build|check|clippy|run)\b|\.{0,2}\/\S|(?:ba|z)?sh\s+\S)/;

/**
 * Whether a command looks like a check of the code: tests, builds, linters, or running a script or program.
 * A measurement heuristic, never a decision: it does not know whether the check covers the edit.
 */
export function isCheckCommand(command: string): boolean {
	return command
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "arg")
		.split(/[;&|\n]+/)
		.some((part) => {
			const stage = part.trim().replace(/^(?:(?:\w+=\S*|env|time|timeout\s+(?:-\S+\s+)*\S+)\s+)+/, "");
			return checkRunner.test(stage);
		});
}

export interface RunSummary {
	run: string;
	model: string;
	durationMs: number;
	turns: number;
	requests: number;
	retries: number;
	errors: string[];
	ttfbMs: { max: number; avg: number };
	maxGapMs: number;
	stalls: number;
	tools: number;
	childCalls: number;
	toolErrors: number;
	toolMaxMs: number;
	thinkingChars: number;
	maxThinkingChars: number;
	selfInterruptions: number;
	restatesUser: number;
	/** Successful `edit` and `write` calls, documents excluded. Files changed through the shell are not counted. */
	codeEdits: number;
	/** No check command ran after the last code edit, including one left by a retried run of this request. */
	uncheckedEdit: boolean;
	/** The session retries this run's request (an `agent_end` with `willRetry`). */
	willRetry: boolean;
	/** Earlier runs of the same request that the session retried. */
	sessionRetries: number;
}

export type RunTraceRecord = { ts: string; run: string } & (
	| { type: "run_start"; model: string }
	| { type: "request_start"; n: number; turn: number; model: string }
	| ({
			type: "request_end";
			n: number;
			turn: number;
			status?: number;
			ttfbMs: number | null;
			durationMs: number;
			chunks: number;
			maxGapMs: number;
			/** Attempts the provider retried after an error status, within this one payload. */
			httpRetries: number;
			stopReason: string;
			error?: string;
	  } & Partial<ThinkingMetrics>)
	| { type: "http_error"; n: number; status: number }
	| { type: "stall"; n: number; idleMs: number; phase: "before-first-chunk" | "mid-stream" }
	| { type: "tool"; name: string; toolCallId: string; parentToolCallId?: string; ms: number; isError: boolean }
	| ({ type: "run_summary" } & RunSummary)
);

// Distributes over the union so each member keeps its own fields.
type RecordData<T> = T extends unknown ? Omit<T, "ts" | "run"> : never;

export interface RunTraceOptions {
	write: (record: RunTraceRecord) => void;
	now?: () => number;
	/** A gap without chunks at least this long counts as a stall. 0 disables. */
	stallWarnMs?: number;
	newId?: () => string;
}

interface RequestSpan {
	n: number;
	turn: number;
	model: string;
	sentAt: number;
	status?: number;
	firstChunkAt?: number;
	lastChunkAt?: number;
	chunks: number;
	maxGapMs: number;
	httpRetries: number;
	stopReason?: string;
	error?: string;
	thinking?: ThinkingMetrics;
}

interface ToolSpan {
	startedAt: number;
	/** An `edit` or `write` of a file that is not a document. */
	codeEdit: boolean;
	check: boolean;
	/** Code edits finished when the call started: a check does not cover an edit that ends during it. */
	editsBefore: number;
}

function toolSpan(startedAt: number, editsBefore: number, name?: string, args?: unknown): ToolSpan {
	// Arguments come from the model and reach this event before validation.
	const input = args && typeof args === "object" ? args : {};
	const path = "path" in input && typeof input.path === "string" ? input.path : undefined;
	const command = "command" in input && typeof input.command === "string" ? input.command : undefined;
	return {
		startedAt,
		codeEdit: (name === "edit" || name === "write") && path !== undefined && !documents.test(path),
		check: name === "bash" && command !== undefined && isCheckCommand(command),
		editsBefore,
	};
}

interface RunState {
	id: string;
	model: string;
	startedAt: number;
	turns: number;
	requests: RequestSpan[];
	open?: RequestSpan;
	tools: Map<string, ToolSpan>;
	toolCount: number;
	childCalls: number;
	toolErrors: number;
	toolMaxMs: number;
	stalls: number;
	codeEdits: number;
	uncheckedEdit: boolean;
}

const failed = (request: RequestSpan) =>
	request.stopReason === "error" || request.stopReason === "superseded" || request.error !== undefined;

export class RunTrace {
	private readonly writeRecord: (record: RunTraceRecord) => void;
	private readonly now: () => number;
	private readonly stallWarnMs: number;
	private readonly newId: () => string;
	private run: RunState | undefined;
	private last: RunSummary | undefined;
	private requestCount = 0;
	private retriedRuns = 0;

	constructor(options: RunTraceOptions) {
		this.writeRecord = options.write;
		this.now = options.now ?? Date.now;
		this.stallWarnMs = options.stallWarnMs ?? 0;
		this.newId = options.newId ?? randomUUID;
	}

	private write(data: RecordData<RunTraceRecord>): void {
		const run = this.run;
		if (!run) return;
		this.writeRecord({ ts: new Date().toISOString(), run: run.id, ...data } as RunTraceRecord);
	}

	startRun(model: string): void {
		this.run = {
			id: this.newId(),
			model,
			startedAt: this.now(),
			turns: 0,
			requests: [],
			tools: new Map(),
			toolCount: 0,
			childCalls: 0,
			toolErrors: 0,
			toolMaxMs: 0,
			stalls: 0,
			codeEdits: 0,
			// A run that repeats a failed one still owes the check of its edits.
			uncheckedEdit: this.retriedRuns > 0 && this.last?.uncheckedEdit === true,
		};
		this.write({ type: "run_start", model });
	}

	turn(): void {
		if (this.run) this.run.turns++;
	}

	/** Opens a request and returns its number, or undefined outside a run. */
	requestStart(model: string): number | undefined {
		const run = this.run;
		if (!run) return undefined;
		this.close("superseded", undefined, undefined);
		const request: RequestSpan = {
			n: ++this.requestCount,
			turn: run.turns,
			model,
			sentAt: this.now(),
			chunks: 0,
			maxGapMs: 0,
			httpRetries: 0,
		};
		run.requests.push(request);
		run.open = request;
		this.write({ type: "request_start", n: request.n, turn: request.turn, model });
		return request.n;
	}

	/** Opens a request when the provider started a response without reporting its payload. */
	ensureRequest(model: string): void {
		if (this.run && !this.run.open) this.requestStart(model);
	}

	response(status: number): void {
		const open = this.run?.open;
		if (!open) return;
		// Providers retry 429/5xx inside one payload and report each attempt only by its status.
		if (open.status !== undefined && open.status >= 400) open.httpRetries++;
		open.status = status;
		if (status >= 400) this.write({ type: "http_error", n: open.n, status });
	}

	chunk(): void {
		const open = this.run?.open;
		if (!open) return;
		const now = this.now();
		this.checkStall(open, now);
		if (open.lastChunkAt === undefined) open.firstChunkAt = now;
		else open.maxGapMs = Math.max(open.maxGapMs, now - open.lastChunkAt);
		open.lastChunkAt = now;
		open.chunks++;
	}

	requestEnd(message: AssistantMessage): void {
		this.close(message.stopReason, message.errorMessage?.slice(0, 160), thinkingMetrics(message.content));
	}

	toolStart(toolCallId: string, name?: string, args?: unknown): void {
		const run = this.run;
		run?.tools.set(toolCallId, toolSpan(this.now(), run.codeEdits, name, args));
	}

	/** `ran` is false for a call stopped before its tool executed, such as a policy block. */
	toolEnd(toolCallId: string, name: string, isError: boolean, parentToolCallId?: string, ran = true): void {
		const run = this.run;
		if (!run) return;
		const span = run.tools.get(toolCallId);
		run.tools.delete(toolCallId);
		const ms = span === undefined ? 0 : this.now() - span.startedAt;
		if (span?.codeEdit && ran && !isError) {
			run.codeEdits++;
			run.uncheckedEdit = true;
		} else if (span?.check && ran && span.editsBefore === run.codeEdits) {
			// A failing check still counts: the model saw the result.
			run.uncheckedEdit = false;
		}
		run.toolCount++;
		if (parentToolCallId) run.childCalls++;
		if (isError) run.toolErrors++;
		run.toolMaxMs = Math.max(run.toolMaxMs, ms);
		this.write({ type: "tool", name, toolCallId, parentToolCallId, ms, isError });
	}

	endRun(willRetry = false): RunSummary | undefined {
		const run = this.run;
		if (!run) return undefined;
		this.close("aborted", undefined, undefined);
		const summary = { ...this.summarize(run), willRetry, sessionRetries: this.retriedRuns };
		this.retriedRuns = willRetry ? this.retriedRuns + 1 : 0;
		this.write({ type: "run_summary", ...summary });
		this.run = undefined;
		this.last = summary;
		return summary;
	}

	describe(): string {
		const lines: string[] = [];
		const open = this.run?.open;
		if (open) {
			const idle = Math.round((this.now() - (open.lastChunkAt ?? open.sentAt)) / 1000);
			lines.push(`Agora: requisição #${open.n} a ${open.model}, ${open.chunks} pedaços, sem dados há ${idle}s.`);
		}
		const last = this.last;
		if (last) {
			lines.push(
				`Último run (${last.model}): ${Math.round(last.durationMs / 1000)}s, ${last.turns} turnos, ${last.requests} requisições, ${last.retries} retry(s)`,
				`TTFB máx ${last.ttfbMs.max} ms (média ${last.ttfbMs.avg}) · maior intervalo ${last.maxGapMs} ms · travamentos ${last.stalls}`,
				`Ferramentas: ${last.tools} (${last.childCalls} filhas, ${last.toolErrors} com erro), mais longa ${last.toolMaxMs} ms`,
				`Raciocínio: ${last.thinkingChars} caracteres (maior bloco ${last.maxThinkingChars}) · ${last.selfInterruptions} autointerrupções · ${last.restatesUser} bloco(s) recontando o pedido`,
			);
			if (last.codeEdits || last.uncheckedEdit)
				lines.push(
					`Edições de código: ${last.codeEdits} · ${last.uncheckedEdit ? "nenhuma verificação reconhecida depois da última" : "verificadas depois da última"}`,
				);
			if (last.sessionRetries) lines.push(`${last.sessionRetries} tentativa(s) anteriores repetidas pela sessão`);
			if (last.willRetry) lines.push("A sessão vai repetir este pedido.");
			if (last.errors.length) lines.push(`Erros: ${last.errors.join(" | ")}`);
		}
		return lines.length ? lines.join("\n") : "Nenhum run registrado nesta sessão: 0 requisições.";
	}

	private checkStall(open: RequestSpan, now: number): void {
		if (this.stallWarnMs <= 0 || !this.run) return;
		const idleMs = now - (open.lastChunkAt ?? open.sentAt);
		if (idleMs < this.stallWarnMs) return;
		this.run.stalls++;
		this.write({
			type: "stall",
			n: open.n,
			idleMs,
			phase: open.lastChunkAt === undefined ? "before-first-chunk" : "mid-stream",
		});
	}

	private close(stopReason: string, error: string | undefined, thinking: ThinkingMetrics | undefined): void {
		const run = this.run;
		const open = run?.open;
		if (!run || !open) return;
		const now = this.now();
		this.checkStall(open, now);
		run.open = undefined;
		open.stopReason = stopReason;
		open.error = error;
		open.thinking = thinking;
		this.write({
			type: "request_end",
			n: open.n,
			turn: open.turn,
			status: open.status,
			ttfbMs: open.firstChunkAt === undefined ? null : open.firstChunkAt - open.sentAt,
			durationMs: now - open.sentAt,
			chunks: open.chunks,
			maxGapMs: open.maxGapMs,
			httpRetries: open.httpRetries,
			stopReason,
			error,
			...thinking,
		});
	}

	private summarize(run: RunState): Omit<RunSummary, "willRetry" | "sessionRetries"> {
		const thinking = run.requests.flatMap((request) => (request.thinking ? [request.thinking] : []));
		const ttfbs = run.requests.flatMap((request) =>
			request.firstChunkAt === undefined ? [] : [request.firstChunkAt - request.sentAt],
		);
		return {
			run: run.id,
			model: run.model,
			durationMs: this.now() - run.startedAt,
			turns: run.turns,
			requests: run.requests.length,
			retries:
				run.requests.filter((request, index) => index < run.requests.length - 1 && failed(request)).length +
				run.requests.reduce((sum, request) => sum + request.httpRetries, 0),
			errors: run.requests.flatMap((request) =>
				request.error !== undefined ? [request.error] : request.stopReason === "error" ? ["error"] : [],
			),
			ttfbMs: {
				max: Math.max(0, ...ttfbs),
				avg: ttfbs.length ? Math.round(ttfbs.reduce((sum, ms) => sum + ms, 0) / ttfbs.length) : 0,
			},
			maxGapMs: Math.max(0, ...run.requests.map((request) => request.maxGapMs)),
			stalls: run.stalls,
			tools: run.toolCount,
			childCalls: run.childCalls,
			toolErrors: run.toolErrors,
			toolMaxMs: run.toolMaxMs,
			thinkingChars: thinking.reduce((sum, metrics) => sum + metrics.thinkingChars, 0),
			maxThinkingChars: Math.max(0, ...thinking.map((metrics) => metrics.thinkingChars)),
			selfInterruptions: thinking.reduce((sum, metrics) => sum + metrics.selfInterruptions, 0),
			restatesUser: thinking.filter((metrics) => metrics.restatesUser).length,
			codeEdits: run.codeEdits,
			uncheckedEdit: run.uncheckedEdit,
		};
	}
}

export interface TraceFile {
	write(record: RunTraceRecord): void;
	writePayload(n: number, payload: unknown): void;
	/** Resolves once queued lines are written. Never rejects. */
	flush(): Promise<void>;
}

/**
 * Appends trace lines next to the session file: `<session>.trace.ndjson`, and `<session>.payload.ndjson`
 * with CIEL_TRACE_PAYLOAD=1. The path is resolved on each write so it follows session switches.
 * In-memory sessions have no file and write nothing. Not `.jsonl`: session listings and the Go history index read
 * every `*.jsonl` in the session folder as a session.
 */
export function createTraceFile(sessionFile: () => string | undefined): TraceFile {
	let queue = Promise.resolve();
	const reported = new Set<string>();
	const append = (suffix: string, line: string) => {
		const session = sessionFile();
		if (!session) return;
		const file = `${session.replace(/\.jsonl$/, "")}${suffix}`;
		queue = queue.then(async () => {
			try {
				await mkdir(dirname(file), { recursive: true });
				await appendFile(file, `${line}\n`, { mode: 0o600 });
			} catch (error) {
				if (reported.has(file)) return;
				reported.add(file);
				process.stderr.write(`Ciel: could not write ${file}: ${error instanceof Error ? error.message : error}\n`);
			}
		});
	};
	return {
		write: (record) => append(".trace.ndjson", JSON.stringify(record)),
		writePayload: (n, payload) => {
			if (process.env.CIEL_TRACE_PAYLOAD === "1") append(".payload.ndjson", JSON.stringify({ n, payload }));
		},
		flush: () => queue,
	};
}

/** One readable line per trace record, for `npm run trace`. */
export function formatTraceRecord(record: RunTraceRecord): string {
	const time = record.ts.slice(11, 23);
	switch (record.type) {
		case "run_start":
			return `${time} run ${record.run} · ${record.model}`;
		case "request_start":
			return `${time}   #${record.n} → ${record.model} (turno ${record.turn})`;
		case "request_end": {
			const ttfb = record.ttfbMs === null ? "ttfb -" : `ttfb ${record.ttfbMs}ms`;
			const status = record.status === undefined ? "" : ` · http ${record.status}`;
			const thinking = record.thinkingChars ? ` · raciocínio ${record.thinkingChars}` : "";
			const error = record.error ? ` · ${record.error}` : "";
			return `${time}   #${record.n} ${record.stopReason}${status} · ${ttfb} · gap ${record.maxGapMs}ms · ${record.durationMs}ms · ${record.chunks} pedaços${thinking}${error}`;
		}
		case "http_error":
			return `${time}   #${record.n} http ${record.status}`;
		case "stall":
			return `${time}   #${record.n} travou ${record.idleMs}ms (${record.phase})`;
		case "tool":
			return `${time}   ${record.parentToolCallId ? "↳ " : ""}${record.name} · ${record.ms}ms${record.isError ? " · erro" : ""}`;
		case "run_summary":
			return `${time} fim ${record.run} · ${record.durationMs}ms · ${record.requests} requisições · ${record.retries} retries · ttfb máx ${record.ttfbMs.max}ms · gap ${record.maxGapMs}ms · ${record.stalls} travamentos · ${record.tools} ferramentas`;
	}
}
