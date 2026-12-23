import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import type { RunSummary } from "../../src/core/diagnostics/run-trace.ts";
import { findMostRecentSession, SessionManager } from "../../src/core/session/session-manager.ts";
import { createHarness, type Harness } from "./harness.ts";

function summaries(h: Harness): RunSummary[] {
	return h.sessionManager
		.getEntries()
		.flatMap((entry) =>
			entry.type === "custom" && entry.customType === "ciel-run-trace" ? [entry.data as RunSummary] : [],
		);
}

it("records a ciel-run-trace entry at the end of a run", async () => {
	const h = await createHarness();
	try {
		h.setResponses([fauxAssistantMessage([fauxThinking("Wait, check."), fauxText("ok")])]);
		await h.session.prompt("hi");
		expect(summaries(h)).toEqual([
			expect.objectContaining({ requests: 1, turns: 1, thinkingChars: 12, selfInterruptions: 1 }),
		]);
	} finally {
		h.cleanup();
	}
});

it("counts tools and turns", async () => {
	const h = await createHarness({ initialActiveToolNames: ["ls"] });
	try {
		h.setResponses([
			fauxAssistantMessage(fauxToolCall("ls", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await h.session.prompt("list");
		expect(summaries(h)).toEqual([expect.objectContaining({ requests: 2, tools: 1, turns: 2 })]);
	} finally {
		h.cleanup();
	}
});

it("records an edit whose later check was blocked, then one whose check ran", async () => {
	const h = await createHarness({ initialActiveToolNames: ["write", "bash"] });
	try {
		const run = async (command: string) => {
			h.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path: "a.js", content: "1;\n" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await h.session.prompt("change a.js");
			return summaries(h).at(-1);
		};
		expect(await run("node a.js && sudo true")).toMatchObject({ codeEdits: 1, uncheckedEdit: true });
		expect(await run("node a.js")).toMatchObject({ codeEdits: 1, uncheckedEdit: false });
	} finally {
		h.cleanup();
	}
});

it("keeps the trace entry out of the model context", async () => {
	const h = await createHarness();
	try {
		let second = "";
		h.setResponses([
			fauxAssistantMessage("one"),
			(ctx: TranscriptContext) => {
				second = JSON.stringify(ctx.messages);
				return fauxAssistantMessage("two");
			},
		]);
		await h.session.prompt("first");
		await h.session.prompt("second");
		expect(summaries(h)).toHaveLength(2);
		expect(second).toContain("first");
		expect(second).not.toContain("ciel-run-trace");
		expect(second).not.toContain("selfInterruptions");
	} finally {
		h.cleanup();
	}
});

it("writes the request detail next to a file-backed session", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-session-"));
	const manager = SessionManager.create(dir, join(dir, "sessions"));
	const g = await createHarness({ sessionManager: manager });
	try {
		g.setResponses([fauxAssistantMessage("ok")]);
		await g.session.prompt("hi");
		await g.session.flushRunTrace();
		const file = manager.getSessionFile()!.replace(/\.jsonl$/, ".trace.ndjson");
		const types = readFileSync(file, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line).type);
		expect(types).toEqual(["run_start", "request_start", "request_end", "run_summary"]);
	} finally {
		g.cleanup();
		rmSync(dir, { recursive: true, force: true });
	}
});

it("pairs each captured payload with its response", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-response-"));
	const manager = SessionManager.create(dir, join(dir, "sessions"));
	const g = await createHarness({ sessionManager: manager });
	try {
		vi.stubEnv("CIEL_TRACE_PAYLOAD", "1");
		g.setResponses([
			async (_ctx, options, _state, model) => {
				await options?.onPayload?.({ input: "sent" }, model);
				return fauxAssistantMessage("answer");
			},
		]);
		await g.session.prompt("hi");
		const file = manager.getSessionFile()!.replace(/\.jsonl$/, ".payload.ndjson");
		const entries = readFileSync(file, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(entries).toMatchObject([
			{ run: expect.any(String), kind: "input", prompt: "hi" },
			{ run: entries[0].run, contentId: expect.any(String), kind: "payload", payload: { input: "sent" } },
			{ run: entries[0].run, kind: "response", response: { content: [{ type: "text", text: "answer" }] } },
		]);
	} finally {
		vi.unstubAllEnvs();
		g.cleanup();
		rmSync(dir, { recursive: true, force: true });
	}
});

it("closes an aborted request and still records the run", async () => {
	const h = await createHarness();
	try {
		h.setResponses([fauxAssistantMessage("a long answer that streams in several chunks")]);
		let aborted = false;
		h.session.subscribe((event) => {
			if (event.type === "message_update" && !aborted) {
				aborted = true;
				void h.session.abort();
			}
		});
		await h.session.prompt("hi");
		expect(aborted).toBe(true);
		expect(summaries(h)).toEqual([expect.objectContaining({ requests: 1 })]);
	} finally {
		h.cleanup();
	}
});

it("shows the last run with /ciel trace", async () => {
	const h = await createHarness();
	try {
		h.setResponses([fauxAssistantMessage("ok")]);
		await h.session.prompt("hi");
		await h.session.prompt("/ciel trace");
		const [status] = h.eventsOfType("ciel_status");
		expect(status?.text).toContain("1 requisições");
	} finally {
		h.cleanup();
	}
});

it("keeps trace files out of the session listing", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-listing-"));
	const sessions = join(dir, "sessions");
	const g = await createHarness({ sessionManager: SessionManager.create(dir, sessions) });
	try {
		g.setResponses([fauxAssistantMessage("ok")]);
		await g.session.prompt("hi");
		await g.session.flushRunTrace();
		const listed = await SessionManager.list(dir, sessions);
		expect(listed.map((info) => info.path)).toEqual([g.sessionManager.getSessionFile()]);
		expect(findMostRecentSession(sessions)).toBe(g.sessionManager.getSessionFile());
	} finally {
		g.cleanup();
		rmSync(dir, { recursive: true, force: true });
	}
});

it("traces requests through the session's provider hooks", async () => {
	const h = await createHarness();
	try {
		h.setResponses([
			async (_ctx, options, _state, model) => {
				await options?.onPayload?.({}, model);
				await options?.onResponse?.({ status: 429, headers: {} }, model);
				await options?.onResponse?.({ status: 200, headers: {} }, model);
				return fauxAssistantMessage("ok");
			},
		]);
		await h.session.prompt("hi");
		expect(summaries(h)).toEqual([expect.objectContaining({ requests: 1, retries: 1 })]);
	} finally {
		h.cleanup();
	}
});
