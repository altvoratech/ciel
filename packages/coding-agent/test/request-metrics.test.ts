import { describe, expect, it } from "vitest";
import {
	collectTurnMetrics,
	formatRequestMetrics,
	latestTurnMetrics,
	requestProgress,
} from "../src/core/diagnostics/request-metrics.ts";
import type { SessionEntry } from "../src/core/session/session-manager.ts";

function usage(input: number, output: number, cost: number) {
	return {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: input + output,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

function entry(id: string, timestamp: string, message: Record<string, unknown>): SessionEntry {
	return { type: "message", id, parentId: null, timestamp, message } as unknown as SessionEntry;
}

describe("request metrics in the transcript", () => {
	const entries: SessionEntry[] = [
		entry("u1", "2026-12-17T10:00:00.000Z", { role: "user", content: "first" }),
		entry("a1", "2026-12-17T10:00:02.000Z", {
			role: "assistant",
			content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
			usage: usage(100, 20, 0.1),
		}),
		entry("tr1", "2026-12-17T10:00:05.000Z", {
			role: "toolResult",
			toolCallId: "call",
			toolName: "read",
			content: [],
			isError: true,
		}),
		entry("a1-final", "2026-12-17T10:00:10.000Z", {
			role: "assistant",
			content: [{ type: "text", text: "done" }],
			usage: usage(200, 30, 0.2),
		}),
		entry("u2", "2026-12-17T10:01:00.000Z", { role: "user", content: "second" }),
		entry("a2", "2026-12-17T10:01:03.000Z", {
			role: "assistant",
			content: [{ type: "text", text: "answer" }],
			usage: usage(50, 10, 0.05),
		}),
	];

	it("groups entries by user request and key them by the final assistant reply", () => {
		const metrics = collectTurnMetrics(entries);
		expect([...metrics.keys()]).toEqual(["a1-final", "a2"]);
		expect(metrics.get("a1-final")).toEqual({
			entryId: "a1-final",
			durationMs: 10_000,
			tokens: 350,
			calls: 1,
			errors: 1,
			tools: "read",
			cost: 0.30000000000000004,
		});
		expect(latestTurnMetrics(entries)?.entryId).toBe("a2");
		expect(latestTurnMetrics(entries)?.calls).toBe(0);
	});

	it("formats metrics as a single compact line", () => {
		const first = collectTurnMetrics(entries).get("a1-final")!;
		expect(formatRequestMetrics(first)).toBe("10.0s · 350 tokens · 1 call · 1 error · $0.300");
	});

	it("counts nested calls like the digest without charging their usage twice", () => {
		const batch = entry("batch", "2026-12-17T10:00:04.000Z", {
			role: "toolResult",
			toolName: "ciel_consulta",
			isError: false,
			usage: usage(10, 5, 0.01),
			nestedCalls: {
				complete: true,
				calls: [
					{ name: "read", status: "error" },
					{ name: "read", status: "ok" },
				],
			},
		});
		const running = [entries[0], batch];
		expect(requestProgress(running)).toMatchObject({
			calls: 3,
			errors: 1,
			tools: "ciel_consulta, read ×2",
			tokens: 15,
		});
		expect(latestTurnMetrics([...running, entries[3]])).toMatchObject({ calls: 3, errors: 1, tokens: 245 });
	});

	it("includes usage entries and ignores unfinished tool-call-only turns", () => {
		const withUsage: SessionEntry[] = [
			...entries,
			{
				type: "usage",
				id: "usage-1",
				parentId: "a2",
				timestamp: "2026-12-17T10:01:05.000Z",
				kind: "cache_warm",
				usage: usage(40, 0, 0.01),
			} as unknown as SessionEntry,
		];
		const latest = latestTurnMetrics(withUsage);
		expect(latest?.entryId).toBe("a2");
		expect(latest?.tokens).toBe(100);
		expect(latest?.durationMs).toBe(5_000);

		const unfinished: SessionEntry[] = [
			...entries,
			entry("u3", "2026-12-17T10:02:00.000Z", { role: "user", content: "third" }),
			entry("a3-tool", "2026-12-17T10:02:02.000Z", {
				role: "assistant",
				content: [{ type: "toolCall", id: "call-3", name: "read", arguments: {} }],
				usage: usage(10, 5, 0.01),
			}),
		];
		expect(latestTurnMetrics(unfinished)).toBeUndefined();
	});

	it("reports the latest request while it still runs", () => {
		const running: SessionEntry[] = [
			...entries,
			entry("u3", "2026-12-17T10:02:00.000Z", { role: "user", content: "third" }),
			entry("a3-tool", "2026-12-17T10:02:02.000Z", {
				role: "assistant",
				content: [{ type: "toolCall", id: "call-3", name: "bash", arguments: {} }],
				usage: usage(10, 5, 0.01),
			}),
			entry("tr3", "2026-12-17T10:02:04.000Z", {
				role: "toolResult",
				toolCallId: "call-3",
				toolName: "bash",
				content: [],
				isError: false,
			}),
		];
		expect(requestProgress(running)).toEqual({
			durationMs: 4_000,
			tokens: 15,
			calls: 1,
			errors: 0,
			tools: "bash",
			cost: 0.01,
		});
		expect(requestProgress(running.slice(0, -2))).toBeUndefined();
		expect(requestProgress([])).toBeUndefined();
	});
});
