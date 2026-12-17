import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { LiveRun } from "../src/modes/interactive/live-run.ts";

describe("LiveRun", () => {
	it("distinguishes silence from writing, tool preparation and waiting for the user", () => {
		vi.stubEnv("CIEL_STALL_WARN_MS", "45000");
		const live = new LiveRun();
		const message = fauxAssistantMessage("");
		live.handleEvent({ type: "agent_start" }, 0);
		live.handleEvent({ type: "turn_start" }, 0);
		expect(live.status(45_000).text).toBe("Provedor sem resposta há 45s");
		for (const type of ["thinking_delta", "text_delta"] as const) {
			live.handleEvent(
				{
					type: "message_update",
					message,
					assistantMessageEvent: { type, partial: message, contentIndex: 0, delta: "abcd" },
				},
				46_000,
			);
		}
		expect(live.status(48_000).text).toBe("Escrevendo 4 · 48s");
		expect(live.estimatedTokens).toBe(2);
		live.handleEvent(
			{
				type: "message_update",
				message,
				assistantMessageEvent: { type: "toolcall_start", partial: message, contentIndex: 1 },
			},
			49_000,
		);
		expect(live.status(50_000).text).toContain("Preparando");
		live.handleEvent({ type: "message_end", message }, 51_000);
		expect(live.estimatedTokens).toBe(0);
		live.setBlocked("question", 52_000);
		expect(live.status(100_000).text).toBe("Aguardando resposta");
		live.setBlocked(undefined, 100_000);
		live.handleEvent({ type: "turn_start" }, 100_000);
		expect(live.status(101_000).text).toBe("Aguardando modelo · 1m 41s");
		expect(live.turn).toBe(2);
		live.handleEvent({ type: "agent_settled", aborted: true });
		expect(live.status().text).toBe("Pronto");
	});

	it("resumes the same turn after compacting and restarts the provider inactivity clock", () => {
		vi.stubEnv("CIEL_STALL_WARN_MS", "45000");
		const live = new LiveRun();
		live.handleEvent({ type: "agent_start" }, 0);
		live.handleEvent({ type: "turn_start" }, 0);
		live.handleEvent({ type: "compaction_start", reason: "threshold" }, 100);
		expect(live.status(60_000).text).toBe("Compactando");
		live.handleEvent(
			{ type: "compaction_end", reason: "threshold", result: undefined, aborted: false, willRetry: false },
			60_000,
		);
		expect(live.status(61_000).text).toBe("Aguardando modelo · 1m 1s");
		expect(live.turn).toBe(1);
		expect(live.status(105_000).text).toBe("Provedor sem resposta há 45s");
	});

	it("restores the remaining tool clock, excluding time spent on approval", () => {
		vi.stubEnv("CIEL_BASH_TIMEOUT_SECONDS", "300");
		const live = new LiveRun();
		live.handleEvent({ type: "agent_start" }, 0);
		live.handleEvent({ type: "tool_execution_start", toolName: "bash", toolCallId: "a", args: {} }, 1000);
		live.setBlocked("permission", 1000);
		expect(live.status(60_000).text).toBe("Aguardando aprovação");
		live.setBlocked(undefined, 61_000);
		live.handleEvent({ type: "tool_execution_start", toolName: "read", toolCallId: "b", args: {} }, 62_000);
		expect(live.status(63_000).text).toBe("read +1 · 1s");
		live.handleEvent({ type: "tool_execution_end", toolName: "read", toolCallId: "b", result: {}, isError: false });
		expect(live.status(64_000).text).toBe("bash · 3s / 300s");
		live.handleEvent(
			{ type: "tool_execution_start", toolName: "bash", toolCallId: "c", args: { timeout: 90 } },
			65_000,
		);
		expect(live.status(66_000).text).toBe("bash +1 · 1s / 90s");
		live.reset();
		expect(live.status().text).toBe("Pronto");
	});
});
