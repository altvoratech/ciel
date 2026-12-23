import { isDeepStrictEqual } from "node:util";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { JsonObject, ToolResultMessage } from "@earendil-works/pi-ai";
import type { BuiltinPrompts } from "../prompts/loader.ts";
import type { NormalizedBuildSystemPromptOptions } from "../prompts/system-prompt.ts";
import type { ReadonlySessionManager, SessionEntry } from "../session/session-manager.ts";
import { findGitPaths } from "../terminal/footer-data-provider.ts";
import { branchSnapshot, isTaskSnapshot } from "../tools/conversation.ts";
import { resolveToCwd } from "../tools/path-utils.ts";
import { ThinkingLoopDetector } from "./thinking-loop.ts";

const readers = new Set(["read", "ls", "grep", "find"]);
const inspection = new Set([...readers, "ciel_consulta", "ciel_map", "ciel_history", "ciel_metrics"]);
const missingPath = /ENOENT|no such file or directory|path not found|file not found/i;

// A pace hint only, never a policy decision. Recognize inspection pipelines and simple audit loops.
export function bashInspection(command: unknown): boolean {
	if (typeof command !== "string" || command.length > 65536) return false;
	const script = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "arg");
	if (/[>`]/.test(script)) return false;
	let reader = false;
	for (const part of script.split(/[;&|\n]+/)) {
		const stage = part
			.trim()
			.replace(/^do\s+/, "")
			.replace(/^\w+=\$\(/, "")
			.replace(/\)$/, "")
			.trim();
		if (!stage || /^(?:for \w+ in |done$|cd\s|echo\b|printf\b|true$)/.test(stage)) continue;
		if (/^sed\s/.test(stage) && /\s(?:-[a-zA-Z]*i|--in-place)/.test(stage)) return false;
		if (
			!/^(?:git\s+(?:-C\s+\S+\s+)?(?:status|diff|show|log|grep|ls-files|rev-parse|blame)|rg|grep|ls|pwd|cat|head|tail|wc|cut|stat|sed|fd|fdfind)(?:\s|$)/.test(
				stage,
			)
		)
			return false;
		reader = true;
	}
	return reader;
}

function inspecting(name: string, args?: JsonObject): boolean {
	return inspection.has(name) || (name === "bash" && bashInspection(args?.command));
}

/** One request's consecutive operations. Intent is presentation metadata; offsets and limits matter. */
class Streaks {
	private previous?: { name: string; args: JsonObject };
	private identical = 0;
	private errors = 0;
	private empty = 0;

	observe(name: string, input: JsonObject | undefined, failed: boolean, empty: boolean) {
		const args = input && { ...input };
		if (args) delete args.i;
		this.identical =
			args && this.previous?.name === name && isDeepStrictEqual(this.previous.args, args) ? this.identical + 1 : 1;
		this.previous = args ? { name, args } : undefined;
		this.errors = failed ? this.errors + 1 : 0;
		this.empty = empty ? this.empty + 1 : 0;
		if (this.errors === 3) return "failures";
		if (this.identical === 3) return "repeat";
		if (this.empty === 3) return "search";
		return undefined;
	}
}

/** A batch is one model round trip. Successful non-reader actions end the investigation. */
class Investigation {
	steps = 0;
	ms = 0;
	direct = 0;
	nested = 0;
	private warnedAt = 0;
	private warnedMs = 0;

	check(prompts: BuiltinPrompts) {
		const steps = this.steps - this.warnedAt;
		const ms = this.ms - this.warnedMs;
		if (!this.direct || steps < 3 || ms < (steps < 6 ? 180_000 : 90_000)) return;
		this.warnedAt = this.steps;
		this.warnedMs = this.ms;
		return prompts
			.read("guardian/pace")
			.replace("{{steps}}", String(this.steps))
			.replace("{{seconds}}", String(Math.round(this.ms / 1000)))
			.replace("{{direct}}", String(this.direct))
			.replace("{{nested}}", String(this.nested));
	}
}

/** Reconstruct the last three rounds from the active lineage, including after a cold resume. */
function taskSignals(manager: ReadonlySessionManager): string[] {
	const current = branchSnapshot(manager);
	if (!current.tasks.length) return [];
	const signals: string[] = [];
	const active = new Map(
		current.tasks.filter((task) => task.status === "in_progress").map((task) => [task.id, task.updatedAt]),
	);
	const stalled = new Set<number>();
	let rounds = 0;
	let nextTurn = false;
	for (
		let entry = manager.getLeafEntry();
		entry;
		entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined
	) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "user") {
			if (rounds || nextTurn) break;
			nextTurn = true;
		} else if (message.role === "assistant") {
			if (message.stopReason === "stop") {
				for (const task of current.tasks)
					if (task.status !== "completed") signals.push(`task.unresolved #${task.id}`);
				break;
			}
			if (nextTurn || message.stopReason !== "toolUse") break;
			if (!active.size) break;
			if (++rounds < 3) continue;
			// Unchanged for three rounds, but not four: emit once, not on every request.
			for (const task of branchSnapshot(manager, entry.parentId).tasks) {
				if (task.status !== "in_progress" || active.get(task.id) !== task.updatedAt) continue;
				if (rounds === 3) stalled.add(task.id);
				else stalled.delete(task.id);
			}
			if (rounds === 4 || !stalled.size) break;
		} else if (
			!rounds &&
			!nextTurn &&
			message.role === "toolResult" &&
			message.toolName === "tasklist" &&
			!message.isError &&
			isTaskSnapshot(message.details)
		) {
			const previous = branchSnapshot(manager, entry.parentId);
			if (previous.revision === message.details.revision) continue;
			for (const task of message.details.tasks) {
				const old = previous.tasks.find((item) => item.id === task.id);
				if (task.status === old?.status) continue;
				if (task.status === "completed" || task.status === "blocked")
					signals.push(`task.${task.status} #${task.id}`);
				else if (old?.status === "blocked") signals.push(`task.resumed #${task.id}`);
				else if (old?.status === "completed") signals.push(`task.reopened #${task.id}`);
			}
		}
	}
	for (const id of stalled) signals.push(`task.stalled #${id}`);
	return signals;
}

/** Consume only new entries on the active branch. Never promote tool output or arguments into system text. */
export class Guardian {
	private detector?: ThinkingLoopDetector;
	private loop = false;
	private readonly flagged = new WeakSet<object>();

	observeStream(event: AgentEvent): boolean {
		if (event.type === "turn_start" || event.type === "agent_end") {
			this.detector = undefined;
			this.loop = false;
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			if (this.loop || this.detector?.finish()) this.flagged.add(event.message);
			this.detector = undefined;
			this.loop = false;
		} else if (event.type === "message_update" && !this.loop) {
			const part = event.assistantMessageEvent;
			if (part.type === "thinking_delta") {
				this.detector ??= new ThinkingLoopDetector();
				this.loop = this.detector.push(part.delta);
			} else if (part.type === "thinking_end" && this.detector) {
				this.loop = this.detector.finish();
			}
			return this.loop;
		}
		return false;
	}

	private investigation = new Investigation();
	private readonly manager: ReadonlySessionManager;
	private cursor: string | null;
	private streaks = new Streaks();
	private children = new Streaks();
	private readonly args = new Map<string, JsonObject>();
	private readonly hints = new Set<string>();
	private readonly sent = new Set<string>();
	private readonly editFailures = new Map<string, number>();
	private nested = 0;
	private failed = 0;
	private unfinished = 0;

	constructor(manager: ReadonlySessionManager) {
		this.manager = manager;
		this.cursor = manager.getLeafId();
	}

	private clearTurn() {
		this.args.clear();
		this.hints.clear();
		this.nested = this.failed = this.unfinished = 0;
	}

	apply(options: NormalizedBuildSystemPromptOptions, prompts: BuiltinPrompts) {
		const pending: SessionEntry[] = [];
		let entry = this.manager.getLeafEntry();
		while (entry && entry.id !== this.cursor) {
			pending.push(entry);
			if (entry.type === "message" && entry.message.role === "user") break;
			entry = entry.parentId ? this.manager.getEntry(entry.parentId) : undefined;
		}
		for (const item of pending.reverse()) {
			this.cursor = item.id;
			if (item.type !== "message") continue;
			const message = item.message;
			if (message.role === "user") {
				this.investigation = new Investigation();
				this.clearTurn();
				this.streaks = new Streaks();
				this.children = new Streaks();
				this.sent.clear();
				this.editFailures.clear();
			} else if (message.role === "assistant") {
				this.clearTurn();
				if (message.stopReason === "toolUse") {
					if (this.flagged.has(message)) this.once("thinking", prompts);
					this.investigation.steps++;
					this.investigation.ms += message.durationMs ?? 0;
				} else {
					this.investigation = new Investigation();
				}
				for (const part of message.content) {
					if (part.type === "toolCall") this.args.set(part.id, part.arguments);
				}
			} else if (message.role === "toolResult") {
				this.observe(message, prompts, options.cwd);
			}
		}
		const section = "ciel-guardian";
		delete options.sections[section];
		if (options.customPrompt || options.forceSystemPrompt !== undefined) return;
		const pace = this.investigation.check(prompts);
		if (pace) this.hints.add(pace);
		const lines = [...this.hints];
		if (options.selectedTools.includes("tasklist") && !options.hiddenTools.includes("tasklist")) {
			const signals = taskSignals(this.manager);
			if (signals.length) lines.push(prompts.read("guardian/tasks").replace("{{signals}}", signals.join("; ")));
		}
		if (this.failed || this.unfinished) {
			lines.push(
				prompts
					.read("guardian/batch")
					.replace("{{total}}", String(this.nested))
					.replace("{{failed}}", String(this.failed))
					.replace("{{unfinished}}", String(this.unfinished)),
			);
		}
		if (!lines.length) return;
		const available = options.selectedTools.filter(
			(name) => readers.has(name) && !options.hiddenTools.includes(name),
		);
		if (available.length) lines.push(`Available readers: ${available.join(", ")}.`);
		options.sections[section] = lines.join("\n");
	}

	private observe(result: ToolResultMessage, prompts: BuiltinPrompts, cwd: string) {
		const { toolName: name, isError, nestedCalls } = result;
		const children = nestedCalls?.calls ?? [];
		const readerBatch =
			name === "codemode" && children.length && children.every((child) => inspecting(child.name, child.arguments));
		if (!isError && !inspecting(name, this.args.get(result.toolCallId)) && !readerBatch)
			this.investigation = new Investigation();
		if (this.investigation.steps) {
			this.investigation.direct++;
			this.investigation.nested += children.length;
		}
		const first = result.content[0];
		const text = first?.type === "text" ? first.text : "";
		this.trackEdit(name, this.args.get(result.toolCallId), isError, text, cwd, prompts);
		const empty =
			!isError &&
			((name === "find" && text === "No files found matching pattern") ||
				(name === "grep" && text === "No matches found"));
		const signal = this.streaks.observe(name, this.args.get(result.toolCallId), isError, empty);
		if (signal) this.hints.add(prompts.read(`guardian/${signal}`));
		// Tool details are arbitrary JSON, including results supplied by extensions.
		const raw = result.details;
		if (
			name === "grep" &&
			!isError &&
			raw &&
			typeof raw === "object" &&
			(("linesTruncated" in raw && raw.linesTruncated) || "matchLimitReached" in raw || "truncation" in raw)
		) {
			this.once("partial", prompts);
		}
		if (isError && text.includes("Blocked by Ciel policy:")) this.once("policy", prompts);
		if (isError && text.includes("Blocked by Ciel policy (rewrite the call):")) this.once("policy-rewrite", prompts);
		let missing = isError && readers.has(name) && missingPath.test(text);
		if (!nestedCalls?.calls.length) this.children = new Streaks();
		for (const child of nestedCalls?.calls ?? []) {
			this.nested++;
			if (child.status !== "unfinished")
				this.trackEdit(child.name, child.arguments, child.status === "error", child.error ?? "", cwd, prompts);
			if (child.status === "error") {
				this.failed++;
				if (readers.has(child.name) && missingPath.test(child.error ?? "")) missing = true;
			} else if (child.status === "unfinished") this.unfinished++;
			const childSignal = this.children.observe(child.name, child.arguments, child.status === "error", false);
			if (childSignal) this.hints.add(prompts.read(`guardian/${childSignal}`));
		}
		if (missing && !this.sent.has("paths")) {
			this.sent.add("paths");
			const root = findGitPaths(cwd)?.repoDir ?? "not detected";
			this.hints.add(
				prompts
					.read("guardian/paths")
					.replace("{{cwd}}", () => cwd)
					.replace("{{root}}", () => root),
			);
		}
	}

	private trackEdit(
		name: string,
		args: JsonObject | undefined,
		failed: boolean,
		text: string,
		cwd: string,
		prompts: BuiltinPrompts,
	) {
		if ((name !== "edit" && name !== "write") || typeof args?.path !== "string") return;
		const path = resolveToCwd(args.path, cwd);
		if (!failed) {
			this.editFailures.delete(path);
			return;
		}
		if (
			name !== "edit" ||
			!/Could not find (?:edits\[|the exact text)|occurrences of (?:edits\[|the text)|edits\[\d+\] overlap in/.test(
				text,
			)
		)
			return;
		const count = (this.editFailures.get(path) ?? 0) + 1;
		this.editFailures.set(path, count);
		if (count === 1) this.hints.add(prompts.read("guardian/edit"));
		if (count === 2) this.hints.add(prompts.read("guardian/edit-repeat"));
	}

	private once(rule: "policy" | "policy-rewrite" | "partial" | "thinking", prompts: BuiltinPrompts) {
		if (this.sent.has(rule)) return;
		this.sent.add(rule);
		this.hints.add(prompts.read(`guardian/${rule}`));
	}
}
