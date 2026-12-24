import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { JsonObject, ToolResultMessage } from "@earendil-works/pi-ai";
import { isPathWithin } from "../../utils/paths.ts";
import type { BuiltinPrompts } from "../prompts/loader.ts";
import type { NormalizedBuildSystemPromptOptions } from "../prompts/system-prompt.ts";
import type { ReadonlySessionManager, SessionEntry } from "../session/session-manager.ts";
import { findGitPaths } from "../terminal/footer-data-provider.ts";
import { branchSnapshot, isTaskSnapshot } from "../tools/conversation.ts";
import { expandPath, resolveToCwd } from "../tools/path-utils.ts";
import { bashFailure } from "./bash-diagnostics.ts";
import { ReadCoverage } from "./read-coverage.ts";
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

/** Decisions come from session JSON. Only the leading rule controls the denial, not tool output. */
function recordedDenial(data: unknown) {
	if (
		!data ||
		typeof data !== "object" ||
		!("status" in data) ||
		data.status !== "deny" ||
		!("toolCallId" in data) ||
		typeof data.toolCallId !== "string" ||
		!("rules" in data) ||
		!Array.isArray(data.rules)
	)
		return undefined;
	const first: unknown = data.rules[0];
	if (!first || typeof first !== "object" || !("rule" in first) || typeof first.rule !== "string") return undefined;
	return { id: data.toolCallId, rule: first.rule };
}

/** One request's consecutive operations. Intent is presentation metadata; offsets and limits matter. */
class Streaks {
	private previous?: { name: string; args: JsonObject; output?: string };
	private identical = 0;
	private errors = 0;
	private empty = 0;
	private readonly searches: { name: string; args: JsonObject; text: string }[] = [];
	private revisits = 0;

	observe(name: string, input: JsonObject | undefined, failed: boolean, empty: boolean, text?: string) {
		const args = input && { ...input };
		if (args) delete args.i;
		const search =
			name === "grep" ||
			name === "find" ||
			name === "ciel_map" ||
			(name === "bash" &&
				typeof args?.command === "string" &&
				/^\s*(rg|grep|fd|fdfind)\s/.test(args.command) &&
				bashInspection(args.command));
		const output = !failed && (search || name === "read") ? text : undefined;
		this.identical =
			args &&
			this.previous?.name === name &&
			this.previous.output === output &&
			isDeepStrictEqual(this.previous.args, args)
				? this.identical + 1
				: 1;
		this.previous = args ? { name, args, output } : undefined;
		this.errors = failed ? this.errors + 1 : 0;
		this.empty = empty ? this.empty + 1 : 0;

		// Catch cycles such as A, B, A, B. Refinements, new pages and changed results are progress.
		if (search && args && output && !empty) {
			const prior = this.searches.findLast((item) => item.name === name && isDeepStrictEqual(item.args, args));
			this.revisits = prior?.text === output ? this.revisits + 1 : 0;
			this.searches.push({ name, args, text: output });
			if (this.searches.length > 8) this.searches.shift();
		} else {
			this.searches.length = 0;
			this.revisits = 0;
		}
		if (this.errors === 3) return "failures";
		if (this.empty === 3) return "search";
		if (this.identical === 3) return "repeat";
		if (this.revisits === 2) return "search-cycle";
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
	private coverage = new ReadCoverage();
	private readonly args = new Map<string, JsonObject>();
	private readonly hints = new Set<string>();
	private readonly sent = new Set<string>();
	private readonly editFailures = new Map<string, number>();
	private readonly denials = new Map<string, string>();
	private readonly rewrites = new Set<string>();
	private localMiss = false;
	private nested = 0;
	private failed = 0;
	private unfinished = 0;

	constructor(manager: ReadonlySessionManager) {
		this.manager = manager;
		this.cursor = manager.getLeafId();
	}

	private clearTurn() {
		this.args.clear();
		this.denials.clear();
		this.hints.clear();
		this.localMiss = false;
		this.nested = this.failed = this.unfinished = 0;
	}

	guidance(options: NormalizedBuildSystemPromptOptions, prompts: BuiltinPrompts): string | undefined {
		const pending: SessionEntry[] = [];
		let entry = this.manager.getLeafEntry();
		while (entry && entry.id !== this.cursor) {
			pending.push(entry);
			if (entry.type === "message" && entry.message.role === "user") break;
			entry = entry.parentId ? this.manager.getEntry(entry.parentId) : undefined;
		}
		for (const item of pending.reverse()) {
			this.cursor = item.id;
			if (item.type === "compaction" || (item.type === "message" && item.message.role === "user")) {
				this.investigation = new Investigation();
				this.clearTurn();
				this.streaks = new Streaks();
				this.children = new Streaks();
				this.coverage = new ReadCoverage();
				this.sent.clear();
				this.rewrites.clear();
				this.editFailures.clear();
				continue;
			}
			if (item.type === "custom" && item.customType === "ciel-decisao") {
				const denial = recordedDenial(item.data);
				if (denial) this.denials.set(denial.id, denial.rule);
			}
			if (item.type !== "message") continue;
			const message = item.message;
			if (message.role === "assistant") {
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
		if (!lines.length && !this.localMiss) return;
		const available = options.selectedTools.filter(
			(name) => (readers.has(name) || name === "ciel_map") && !options.hiddenTools.includes(name),
		);
		if (this.localMiss) {
			const search = [];
			if (available.includes("ciel_map")) search.push("ciel_map (action: files)");
			if (available.includes("find")) search.push("find");
			lines.push(
				prompts
					.read("guardian/local-path")
					.replace("{{search}}", search.length ? ` with ${search.join(" or ")}` : ""),
			);
		}
		if (available.length) lines.push(`Available readers: ${available.join(", ")}.`);
		return lines.join("\n");
	}

	private observe(result: ToolResultMessage, prompts: BuiltinPrompts, cwd: string) {
		const { toolName: name, isError, nestedCalls } = result;
		const children = nestedCalls?.calls ?? [];
		const args = this.args.get(result.toolCallId);
		const readerBatch =
			name === "codemode" && children.length && children.every((child) => inspecting(child.name, child.arguments));
		if (!isError && !inspecting(name, args) && !readerBatch) this.investigation = new Investigation();
		if (this.investigation.steps) {
			this.investigation.direct++;
			this.investigation.nested += children.length;
		}
		const first = result.content[0];
		const text = first?.type === "text" ? first.text : "";
		this.trackEdit(name, args, isError, text, cwd, prompts);
		const issue = isError ? this.diagnose(name, result.toolCallId, args, text, prompts) : undefined;
		const empty =
			issue === "empty" ||
			(!isError &&
				((name === "find" && text === "No files found matching pattern") ||
					(name === "grep" && text === "No matches found")));
		const signal = this.streaks.observe(name, args, isError && !empty, empty, text);
		if (signal === "search-cycle") this.once(signal, prompts);
		else if (signal) this.hints.add(prompts.read(`guardian/${signal}`));
		if (name === "read" && !isError && args && this.coverage.observe(args, text, cwd) && signal !== "repeat") {
			this.once("reread", prompts);
		}
		if (nestedCalls && !nestedCalls.complete) this.coverage = new ReadCoverage();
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
		if (issue === "paths") this.pathMiss(args, cwd, prompts);
		if (!nestedCalls?.calls.length) this.children = new Streaks();
		for (const child of nestedCalls?.calls ?? []) {
			this.nested++;
			if (child.status !== "unfinished")
				this.trackEdit(child.name, child.arguments, child.status === "error", child.error ?? "", cwd, prompts);
			const childIssue =
				child.status === "error"
					? this.diagnose(child.name, child.id, child.arguments, child.error ?? "", prompts)
					: undefined;
			const failed = child.status === "error" && childIssue !== "empty";
			if (failed) this.failed++;
			else if (child.status === "unfinished") this.unfinished++;
			if (childIssue === "paths") this.pathMiss(child.arguments, cwd, prompts);
			const childSignal = this.children.observe(child.name, child.arguments, failed, childIssue === "empty");
			if (childSignal) this.hints.add(prompts.read(`guardian/${childSignal}`));
		}
	}

	private pathMiss(args: JsonObject | undefined, cwd: string, prompts: BuiltinPrompts) {
		if (this.sent.has("paths") && this.sent.has("local-path")) return;
		const root = findGitPaths(cwd)?.repoDir;
		const path = typeof args?.path === "string" ? args.path : undefined;
		if (
			root &&
			path &&
			!path.startsWith("file://") &&
			!isAbsolute(expandPath(path)) &&
			isPathWithin(root, resolveToCwd(path, cwd))
		) {
			if (!this.sent.has("local-path")) {
				this.sent.add("local-path");
				this.localMiss = true;
			}
			return;
		}
		if (this.sent.has("paths")) return;
		this.sent.add("paths");
		this.hints.add(
			prompts
				.read("guardian/paths")
				.replace("{{cwd}}", () => cwd)
				.replace("{{root}}", () => root ?? "not detected"),
		);
	}

	private diagnose(name: string, id: string, args: JsonObject | undefined, text: string, prompts: BuiltinPrompts) {
		const rule = this.denials.get(id);
		if (rule) {
			if (text.startsWith("Blocked by Ciel policy:")) this.once("policy", prompts);
			if (text.startsWith("Blocked by Ciel policy (rewrite the call):") && !this.rewrites.has(rule)) {
				this.rewrites.add(rule);
				const hint =
					rule === "escrita-alvo-dinamico"
						? "policy-output"
						: rule === "git-separado"
							? "policy-publish"
							: "policy-rewrite";
				this.hints.add(prompts.read(`guardian/${hint}`));
			}
			return undefined;
		}
		if ((readers.has(name) || name === "edit") && missingPath.test(text)) return "paths";
		if (name !== "bash") return undefined;
		const failure = bashFailure(args?.command, text);
		if (failure === "paths" || failure === "empty") return failure;
		if (failure) this.once(failure, prompts);
		return undefined;
	}

	private trackEdit(
		name: string,
		args: JsonObject | undefined,
		failed: boolean,
		text: string,
		cwd: string,
		prompts: BuiltinPrompts,
	) {
		if (name !== "edit" && name !== "write") return;
		// A failed edit also calls for a fresh read before retrying.
		const path = typeof args?.path === "string" ? resolveToCwd(args.path, cwd) : undefined;
		if (path) this.coverage.forget(path);
		if (!failed) {
			if (path) this.editFailures.delete(path);
			return;
		}
		if (name !== "edit") return;
		if (
			/^(?:Validation failed for tool "edit"|Invalid arguments for tool "edit"|Edit tool input is invalid|(?:edits\[\d+\]\.)?oldText must not be empty)/.test(
				text,
			)
		) {
			this.once("edit-input", prompts);
			return;
		}
		if (/^No changes made to /.test(text)) {
			this.once("edit-unchanged", prompts);
			return;
		}
		if (!path) return;
		const mismatch = /Could not find (?:edits\[|the exact text)/.test(text);
		const ambiguous = /occurrences of (?:edits\[|the text)/.test(text);
		const overlap = /edits\[\d+\] overlap in/.test(text);
		if (!mismatch && !ambiguous && !overlap) return;
		const count = (this.editFailures.get(path) ?? 0) + 1;
		this.editFailures.set(path, count);
		if (count > 2) return;
		if (count === 2) this.hints.add(prompts.read("guardian/edit-repeat"));
		if (mismatch) this.hints.add(prompts.read("guardian/edit"));
		if (ambiguous) this.hints.add(prompts.read("guardian/edit-ambiguous"));
		if (overlap) this.hints.add(prompts.read("guardian/edit-overlap"));
	}

	private once(
		rule:
			| "policy"
			| "bash-command"
			| "bash-usage"
			| "bash-check"
			| "partial"
			| "thinking"
			| "reread"
			| "search-cycle"
			| "edit-input"
			| "edit-unchanged",
		prompts: BuiltinPrompts,
	) {
		if (this.sent.has(rule)) return;
		this.sent.add(rule);
		this.hints.add(prompts.read(`guardian/${rule}`));
	}
}
