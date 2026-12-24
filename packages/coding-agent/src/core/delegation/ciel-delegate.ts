// One bounded batch per parent tool call. Child transcripts only exist in memory.
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { stripAnsi } from "../../utils/ansi.ts";
import { isPathWithin } from "../../utils/paths.ts";
import { addUsageToTotals, combineUsage, createUsageTotals, type UsageTotals } from "../diagnostics/usage-totals.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { DefaultResourceLoader } from "../resources/resource-loader.ts";
import type { createAgentSession } from "../sdk.ts";
import type { AgentSession } from "../session/agent-session.ts";
import { modeEntry } from "../session/modes/ciel-mode.ts";
import { SessionManager } from "../session/session-manager.ts";
import { SettingsManager } from "../settings/settings-manager.ts";
import { resolveReadPath } from "../tools/path-utils.ts";
import { delegateRenderers } from "../tools/renderers/ciel-delegate.ts";
import { toolIntent } from "../tools/tool-definition-wrapper.ts";

const readers = ["read", "ls", "find", "grep", "ciel_map"];
const taskSchema = Type.Object(
	{
		prompt: Type.String({ minLength: 1, maxLength: 4000 }),
		cwd: Type.Optional(Type.String({ maxLength: 4096, description: "Subdirectory of the current project." })),
		model: Type.Optional(
			Type.String({
				minLength: 1,
				maxLength: 512,
				description: "Exact provider/id from the parent's scoped models. Omit to use the current model.",
			}),
		),
		tools: Type.Optional(
			Type.Array(Type.Union(readers.map((name) => Type.Literal(name))), {
				uniqueItems: true,
				maxItems: readers.length,
			}),
		),
		maxTurns: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
		maxOutputTokens: Type.Optional(Type.Integer({ minimum: 1, maximum: 16384 })),
		timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 180 })),
	},
	{ additionalProperties: false },
);
const schema = Type.Object(
	{
		i: toolIntent,
		tasks: Type.Array(taskSchema, { minItems: 1, maxItems: 6 }),
	},
	{ additionalProperties: false },
);

type Task = Static<typeof taskSchema>;
type Status = "queued" | "running" | "ok" | "error" | "timeout" | "cancelled" | "budget";
/** One child tool call as the transcript shows it: the tool and its path, pattern or command. */
export interface ToolCallSummary {
	name: string;
	summary: string;
}
export interface Progress {
	status: Status;
	turns: number;
	calls: number;
	tokens: number;
	durationMs: number;
	/** The last five calls of the child, oldest first. */
	toolCalls: ToolCallSummary[];
	usage: UsageTotals;
	/** The message of the failure that ended the child. */
	error?: string;
}

const recentCalls = 5;
const summaryWidth = 60;

export function newProgress(): Progress {
	return { status: "queued", turns: 0, calls: 0, tokens: 0, durationMs: 0, toolCalls: [], usage: createUsageTotals() };
}

/** A copy that later updates of the child do not change. */
export function snapshotProgress<T extends Progress>(p: T): T {
	return { ...p, toolCalls: [...p.toolCalls], usage: { ...p.usage } };
}

function recordCall(p: Progress, name: string, args: unknown) {
	let text = "";
	if (args && typeof args === "object")
		for (const key of ["command", "pattern", "path"] as const) {
			const value: unknown = Reflect.get(args, key);
			if (typeof value === "string" && value) {
				text = value;
				break;
			}
		}
	// The cut adds terminal resets around the ellipsis; the stored summary is plain text.
	const summary = stripAnsi(truncateToWidth(text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim(), summaryWidth, "…"));
	p.toolCalls.push({ name, summary });
	if (p.toolCalls.length > recentCalls) p.toolCalls.shift();
}

/** Only the explicitly selected Build tool can start a batch; children cannot delegate. */
export function createDelegate(parent: () => AgentSession, create: typeof createAgentSession, agentDir: string) {
	return {
		name: "ciel_delegate",
		label: "Investigações",
		description:
			"Run up to six independent read-only investigations, two at a time. Each starts with only its prompt and a subset of active built-in readers. Defaults per task: current model, 4 model turns, 4096 output tokens, 60 seconds. Request evidence with paths. Results follow input order.",
		promptSnippet: "Delegate independent read-only investigations.",
		promptGuidelines: ["Use ciel_delegate only for independent read-only investigations."],
		parameters: schema,
		exposure: "model-only",
		executionMode: "sequential",
		defaultActive: false,
		...delegateRenderers,
		async execute(toolCallId, { tasks }, signal, update, ctx) {
			const session = parent();
			const active = new Set(session.getActiveToolNames());
			const available = session
				.getAllTools()
				.filter(
					(tool) => tool.sourceInfo.source === "builtin" && active.has(tool.name) && readers.includes(tool.name),
				)
				.map((tool) => tool.name);
			const root = realpathSync(ctx.cwd);
			const progress: Progress[] = tasks.map(newProgress);
			const answers: string[] = [];
			const notify = () => update?.({ content: [], details: { tasks: progress.map(snapshotProgress) } });
			let usage: Usage | undefined;
			let next = 0;
			const worker = async () => {
				while (next < tasks.length) {
					const index = next++;
					const task = tasks[index];
					const p = progress[index];
					if (signal?.aborted) {
						p.status = "cancelled";
						continue;
					}
					p.status = "running";
					notify();
					const start = performance.now();
					const deadline = AbortSignal.timeout((task.timeoutSeconds ?? 60) * 1000);
					const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
					try {
						const cwd = realpathSync(resolve(root, task.cwd ?? "."));
						if (!isPathWithin(root, cwd) || !statSync(cwd).isDirectory())
							throw new Error("Invalid task directory");
						const tools = task.tools ?? available;
						if (tools.some((name) => !available.includes(name))) throw new Error("Reader unavailable in parent");
						answers[index] = await investigate(task, {
							session,
							toolCallId,
							create,
							cwd,
							agentDir,
							tools,
							stop,
							p,
							notify,
							record: (u) => {
								usage = usage ? combineUsage(usage, u) : u;
							},
						});
					} catch (error) {
						p.status = "error";
						answers[index] = error instanceof Error ? error.message : "Investigation failed";
						p.error = answers[index];
					} finally {
						// A deadline that fires after the answer arrived does not undo it.
						if (stop.aborted && (p.status === "running" || p.status === "error"))
							p.status = signal?.aborted ? "cancelled" : "timeout";
						p.durationMs = Math.round(performance.now() - start);
						notify();
					}
				}
			};
			await Promise.all([worker(), worker()]);
			// The model reads only these fields; the tool calls, usage and error stay in `details` for display.
			const results = progress.map(({ status, turns, calls, tokens, durationMs }, index) => {
				const answer = answers[index] ?? "";
				return {
					status,
					turns,
					calls,
					tokens,
					durationMs,
					answer: answer.length > 6000 ? `${answer.slice(0, 6000)}… [truncated]` : answer,
				};
			});
			return {
				content: [{ type: "text", text: JSON.stringify(results) }],
				details: { tasks: progress },
				// A task stopped by its budget still returns a usable partial answer.
				isError: progress.every((p) => p.status !== "ok" && p.status !== "budget"),
				usage,
			};
		},
	} satisfies ToolDefinition<typeof schema, { tasks: Progress[] }>;
}

interface Investigation {
	session: AgentSession;
	specialist?: { instructions: string; onCall: (name: string) => void };
	/** The parent's `ciel_delegate` call: policy decisions and extension events of child calls carry it. */
	toolCallId: string;
	create: typeof createAgentSession;
	cwd: string;
	agentDir: string;
	tools: string[];
	stop: AbortSignal;
	p: Progress;
	notify: () => void;
	record: (usage: Usage) => void;
}

export async function investigate(
	task: Task,
	{ session, toolCallId, create, cwd, agentDir, tools, stop, p, notify, record, specialist }: Investigation,
) {
	const current = session.model;
	if (!current) throw new Error("No model selected");
	const selection =
		task.model && task.model !== `${current.provider}/${current.id}`
			? session.scopedModels.find(({ model }) => `${model.provider}/${model.id}` === task.model)
			: { model: current, thinkingLevel: session.thinkingLevel };
	if (!selection) throw new Error("Model outside parent scope");
	const sessionManager = SessionManager.inMemory(cwd);
	sessionManager.appendCustomEntry(modeEntry, { mode: specialist ? "build" : "ask" });
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: false },
		retry: { enabled: false, provider: { maxRetries: 0 } },
		cacheWarming: "off",
		images: { blockImages: true },
		...(specialist
			? {
					shellCommandPrefix: session.settingsManager.getShellCommandPrefix(),
					shellPath: session.settingsManager.getShellPath(),
				}
			: {}),
	});
	// A fresh, unloaded loader has no project extensions, templates, skills or context files.
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
	if (specialist) resourceLoader.getAppendSystemPrompt = () => [specialist.instructions];
	const { session: child } = await create({
		cwd,
		agentDir,
		model: selection.model,
		thinkingLevel: selection.thinkingLevel ?? session.thinkingLevel,
		modelRuntime: session.modelRuntime,
		tools,
		sessionManager,
		settingsManager,
		resourceLoader,
	});
	const abort = () => {
		void child.abort();
	};
	stop.addEventListener("abort", abort, { once: true });
	try {
		stop.throwIfAborted();
		let remaining = task.maxOutputTokens ?? 4096;
		const stream = child.agent.streamFunction;
		child.agent.streamFunction = (model, context, options) =>
			stream(model, context, {
				...options,
				...(specialist ? {} : { maxTokens: Math.min(model.maxTokens || remaining, remaining) }),
				signal: options?.signal ? AbortSignal.any([options.signal, stop]) : stop,
			});
		const check = child.agent.beforeToolCall;
		child.agent.beforeToolCall = async (call, signal) => {
			if (stop.aborted || (!specialist && p.calls >= 16))
				return { block: true, reason: "Task stopped or call limit reached" };
			p.calls++;
			recordCall(p, call.toolCall.name, call.args);
			notify();
			if (specialist) {
				const name = call.toolCall.name;
				if (!tools.includes(name) || !session.getActiveToolNames().includes(name))
					return { block: true, reason: "Tool unavailable in parent" };
				specialist.onCall(name);
				// The parent owns the approval queue and history. Do not ask again in the headless child.
				return session.beforeNestedToolCall(call, signal, toolCallId, cwd);
			}
			const decision = await check?.(call, signal);
			if (decision?.block) return decision;
			const { args, toolCall } = call;
			if (!session.getActiveToolNames().includes(toolCall.name)) return { block: true, reason: "Reader disabled" };
			if (toolCall.name !== "ciel_map") {
				const path =
					args && typeof args === "object" && "path" in args && typeof args.path === "string" ? args.path : ".";
				const target = realpathSync(resolveReadPath(path || ".", cwd));
				if (!isPathWithin(cwd, target)) return { block: true, reason: "Outside task directory" };
				const info = statSync(target);
				if (!info.isDirectory() && !info.isFile()) return { block: true, reason: "Unsupported file type" };
				return session.beforeNestedToolCall(
					{ ...call, args: { ...toolCall.arguments, path: target } },
					signal,
					toolCallId,
				);
			}
			return session.beforeNestedToolCall(call, signal, toolCallId);
		};
		const finish = child.agent.finishTurn;
		child.agent.finishTurn = async (turn, signal) => {
			const decision = await finish?.(turn, signal);
			const { usage } = turn.message;
			record(usage);
			p.turns++;
			p.tokens += usage.totalTokens;
			addUsageToTotals(p.usage, usage);
			remaining -= usage.output;
			notify();
			if (stop.aborted || (!specialist && (p.turns >= (task.maxTurns ?? 4) || remaining <= 0 || p.calls >= 16)))
				return { action: "end" };
			return decision ?? undefined;
		};
		await child.prompt(task.prompt, { expandPromptTemplates: false });
		const last = child.messages.findLast((m) => m.role === "assistant");
		if (!last || last.stopReason === "error" || last.stopReason === "aborted")
			throw new Error((specialist && last?.errorMessage) || "Child model failed");
		p.status = last.stopReason === "stop" && !last.content.some((c) => c.type === "toolCall") ? "ok" : "budget";
		return child.getLastAssistantText() ?? "";
	} finally {
		stop.removeEventListener("abort", abort);
		child.dispose();
	}
}
