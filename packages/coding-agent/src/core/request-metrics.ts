import type { Usage } from "@earendil-works/pi-ai/compat";
import type { SessionEntry } from "./session-manager.ts";
import { formatTokens, formatToolDuration } from "./tools/render-utils.ts";

/** Summary of one user request, from its user message through its final assistant reply. */
export interface RequestMetrics {
	entryId: string;
	durationMs: number;
	tokens: number;
	calls: number;
	errors: number;
	tools: string;
	cost: number;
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

/**
 * Group branch entries into user requests. A request is keyed by its final assistant entry so the
 * transcript can place its summary immediately after that reply, including after `--continue`.
 */
export function collectTurnMetrics(entries: readonly SessionEntry[]): Map<string, RequestMetrics> {
	const result = new Map<string, RequestMetrics>();
	let turn: TurnAccumulator | undefined;

	const finalize = () => {
		if (!turn?.lastAssistantId || !turn.lastTimestamp) {
			turn = undefined;
			return;
		}
		const parsedDuration = Date.parse(turn.lastTimestamp) - Date.parse(turn.userTimestamp);
		const durationMs = Number.isFinite(parsedDuration) ? Math.max(0, parsedDuration) : 0;
		const tools = Array.from(turn.tools, ([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(", ");
		result.set(turn.lastAssistantId, {
			entryId: turn.lastAssistantId,
			durationMs,
			tokens: turn.tokens,
			calls: turn.calls,
			errors: turn.errors,
			tools,
			cost: turn.cost,
		});
		turn = undefined;
	};

	for (const entry of entries) {
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "user") {
				finalize();
				turn = {
					userTimestamp: entry.timestamp,
					tokens: 0,
					calls: 0,
					errors: 0,
					cost: 0,
					tools: new Map(),
				};
				continue;
			}
			if (!turn) continue;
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
				turn.lastTimestamp = entry.timestamp;
				addUsage(turn, message.usage);
			}
			continue;
		}
		if (
			(entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") &&
			entry.usage &&
			turn
		) {
			turn.lastTimestamp = entry.timestamp;
			addUsage(turn, entry.usage);
		}
	}
	finalize();
	return result;
}

export function latestTurnMetrics(entries: readonly SessionEntry[]): RequestMetrics | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type === "message" && entry.message.role === "user") {
			const metrics = collectTurnMetrics(entries.slice(index));
			return Array.from(metrics.values()).at(-1);
		}
	}
	return undefined;
}

export function formatRequestMetrics(metrics: RequestMetrics): string {
	const parts: string[] = [];
	if (metrics.durationMs >= 0) parts.push(formatToolDuration(metrics.durationMs));
	if (metrics.tokens > 0) parts.push(`${formatTokens(metrics.tokens)} tokens`);
	if (metrics.calls > 0) parts.push(`${metrics.calls} ${metrics.calls === 1 ? "chamada" : "chamadas"}`);
	if (metrics.errors > 0) parts.push(`${metrics.errors} ${metrics.errors === 1 ? "erro" : "erros"}`);
	if (metrics.cost > 0) parts.push(`$${metrics.cost.toFixed(3)}`);
	return parts.join(" · ");
}
