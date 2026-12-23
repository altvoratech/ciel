import type { Usage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "../session/session-manager.ts";
import { formatTokens, formatToolDuration } from "../tools/render-utils.ts";

/** Counts of one user request, from its user message through its latest entry. */
export interface RequestProgress {
	durationMs: number;
	tokens: number;
	calls: number;
	errors: number;
	tools: string;
	cost: number;
}

/** Summary of one finished user request, keyed by its final assistant reply. */
export interface RequestMetrics extends RequestProgress {
	entryId: string;
}

interface TurnAccumulator {
	userTimestamp: string;
	lastTimestamp?: string;
	lastAssistantId?: string;
	tokens: number;
	calls: number;
	errors: number;
	cost: number;
	tools: Map<string, number>;
}

function usageTokens(usage: Usage): number {
	const split = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	return split > 0 ? split : (usage.totalTokens ?? 0);
}

function addUsage(turn: TurnAccumulator, usage: Usage | undefined): void {
	if (!usage) return;
	turn.tokens += usageTokens(usage);
	turn.cost += usage.cost.total;
}

function startTurn(userTimestamp: string): TurnAccumulator {
	return { userTimestamp, tokens: 0, calls: 0, errors: 0, cost: 0, tools: new Map() };
}

/** Count one entry that follows the request's user message. */
function addEntry(turn: TurnAccumulator, entry: SessionEntry): void {
	if (entry.type === "message") {
		const message = entry.message;
		if (message.role === "assistant") {
			if (!message.content.some((block) => block.type === "toolCall")) {
				turn.lastAssistantId = entry.id;
			}
			turn.lastTimestamp = entry.timestamp;
			addUsage(turn, message.usage);
		} else if (message.role === "toolResult") {
			turn.calls++;
			if (message.isError) turn.errors++;
			turn.tools.set(message.toolName, (turn.tools.get(message.toolName) ?? 0) + 1);
			// Nested usage is already included in the parent. Count only the recorded operations here.
			for (const call of message.nestedCalls?.calls ?? []) {
				turn.calls++;
				if (call.status === "error") turn.errors++;
				turn.tools.set(call.name, (turn.tools.get(call.name) ?? 0) + 1);
			}
			turn.lastTimestamp = entry.timestamp;
			addUsage(turn, message.usage);
		}
		return;
	}
	if ((entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") && entry.usage) {
		turn.lastTimestamp = entry.timestamp;
		addUsage(turn, entry.usage);
	}
}

function summarize(turn: TurnAccumulator): RequestProgress | undefined {
	if (!turn.lastTimestamp) return undefined;
	const parsedDuration = Date.parse(turn.lastTimestamp) - Date.parse(turn.userTimestamp);
	return {
		durationMs: Number.isFinite(parsedDuration) ? Math.max(0, parsedDuration) : 0,
		tokens: turn.tokens,
		calls: turn.calls,
		errors: turn.errors,
		tools: Array.from(turn.tools, ([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(", "),
		cost: turn.cost,
	};
}

function isUserMessage(entry: SessionEntry): boolean {
	return entry.type === "message" && entry.message.role === "user";
}

/**
 * Group branch entries into user requests. A request is keyed by its final assistant entry so the
 * transcript can place its summary immediately after that reply, including after `--continue`.
 */
export function collectTurnMetrics(entries: readonly SessionEntry[]): Map<string, RequestMetrics> {
	const result = new Map<string, RequestMetrics>();
	let turn: TurnAccumulator | undefined;

	const finalize = () => {
		const progress = turn && summarize(turn);
		if (turn?.lastAssistantId && progress) {
			result.set(turn.lastAssistantId, { entryId: turn.lastAssistantId, ...progress });
		}
		turn = undefined;
	};

	for (const entry of entries) {
		if (isUserMessage(entry)) {
			finalize();
			turn = startTurn(entry.timestamp);
		} else if (turn) {
			addEntry(turn, entry);
		}
	}
	finalize();
	return result;
}

export function latestTurnMetrics(entries: readonly SessionEntry[]): RequestMetrics | undefined {
	const index = entries.findLastIndex(isUserMessage);
	if (index === -1) return undefined;
	return Array.from(collectTurnMetrics(entries.slice(index)).values()).at(-1);
}

/**
 * The latest user request so far, also while it still runs. `entries` is a branch path in order;
 * entries before the last user message are ignored.
 */
export function requestProgress(entries: readonly SessionEntry[]): RequestProgress | undefined {
	const index = entries.findLastIndex(isUserMessage);
	const user = entries[index];
	if (!user) return undefined;
	const turn = startTurn(user.timestamp);
	for (const entry of entries.slice(index + 1)) addEntry(turn, entry);
	return summarize(turn);
}

export function formatRequestMetrics(metrics: RequestProgress): string {
	const parts: string[] = [];
	if (metrics.durationMs >= 0) parts.push(formatToolDuration(metrics.durationMs));
	if (metrics.tokens > 0) parts.push(`${formatTokens(metrics.tokens)} tokens`);
	if (metrics.calls > 0) parts.push(`${metrics.calls} ${metrics.calls === 1 ? "call" : "calls"}`);
	if (metrics.errors > 0) parts.push(`${metrics.errors} ${metrics.errors === 1 ? "error" : "errors"}`);
	if (metrics.cost > 0) parts.push(`$${metrics.cost.toFixed(3)}`);
	return parts.join(" · ");
}
