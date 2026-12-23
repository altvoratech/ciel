import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxThinking } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createTraceFile,
	formatTraceRecord,
	isCheckCommand,
	RunTrace,
	type RunTraceRecord,
	thinkingMetrics,
} from "../src/core/diagnostics/run-trace.ts";

function setup(stallWarnMs = 0) {
	const records: RunTraceRecord[] = [];
	const clock = { now: 0 };
	const trace = new RunTrace({
		write: (record) => records.push(record),
		now: () => clock.now,
		stallWarnMs,
		newId: () => "run-1",
	});
	const of = <T extends RunTraceRecord["type"]>(type: T) =>
		records.filter((record): record is Extract<RunTraceRecord, { type: T }> => record.type === type);
	return { trace, clock, records, of };
}

describe("thinkingMetrics", () => {
	it("counts reasoning, self-interruptions and a restated request", () => {
		const message = fauxAssistantMessage([fauxThinking("The user asks X. Wait, hmm."), fauxText("ok")]);
		expect(thinkingMetrics(message.content)).toEqual({
			thinkingChars: 27,
			textChars: 2,
			selfInterruptions: 2,
			restatesUser: true,
		});
	});
});

describe("isCheckCommand", () => {
	it.each([
		"npm run check",
		"cd pkg && go test ./... 2>&1 | tail -5",
		"CI=1 timeout 60 npx vitest --run a.test.ts",
		"cargo clippy",
		"./scripts/smoke.sh",
		"node script.mjs",
		"npm test",
	])("accepts %s", (command) => expect(isCheckCommand(command)).toBe(true));
	it.each([
		"git diff",
		"rg 'npm test' src",
		"npm install",
		"npm run",
		"cat Makefile",
		'echo "go test"',
		"go mod tidy",
		"git commit -m x",
	])("rejects %s", (command) => expect(isCheckCommand(command)).toBe(false));
});

describe("RunTrace", () => {
	it("reports a code edit without a later check", () => {
		const { trace } = setup();
		const call = (name: string, args: object, { isError = false, ran = true } = {}) => {
			trace.toolStart("t", name, args);
			trace.toolEnd("t", name, isError, undefined, ran);
		};
		const edit = () => call("edit", { path: "a.ts" });
		const run = (steps: () => void, willRetry = false) => {
			trace.startRun("faux/m");
			steps();
			const summary = trace.endRun(willRetry);
			return [summary?.codeEdits, summary?.uncheckedEdit];
		};
		const check = { command: "npm test" };
		expect(run(edit)).toEqual([1, true]);
		expect(trace.describe()).toContain("nenhuma verificação reconhecida");
		expect(
			run(() => {
				edit();
				call("bash", check);
			}),
		).toEqual([1, false]);
		expect(
			run(() => {
				edit();
				call("bash", check, { isError: true });
			}),
		).toEqual([1, false]);
		expect(
			run(() => {
				edit();
				call("bash", check, { isError: true, ran: false });
			}),
		).toEqual([1, true]);
		expect(
			run(() => {
				edit();
				call("bash", { command: "git diff" });
			}),
		).toEqual([1, true]);
		expect(
			run(() => {
				call("bash", check);
				edit();
			}),
		).toEqual([1, true]);
		expect(run(() => call("write", { path: "README.md" }))).toEqual([0, false]);
		expect(run(() => call("edit", { path: "a.ts" }, { isError: true }))).toEqual([0, false]);
		// A check that started before the edit ended does not cover it.
		expect(
			run(() => {
				trace.toolStart("check", "bash", check);
				edit();
				trace.toolEnd("check", "bash", false);
			}),
		).toEqual([1, true]);
		// A retried run hands its pending check to the next one, and only to it.
		expect(run(edit, true)).toEqual([1, true]);
		expect(run(() => {})).toEqual([0, true]);
		expect(run(() => {})).toEqual([0, false]);
	});

	it("measures time to first chunk and the largest gap", () => {
		const { trace, clock, of } = setup();
		trace.startRun("faux/m");
		trace.turn();
		trace.requestStart("faux/m");
		for (const at of [100, 150, 400]) {
			clock.now = at;
			trace.chunk();
		}
		clock.now = 450;
		trace.requestEnd(fauxAssistantMessage("ok"));
		const [end] = of("request_end");
		expect(end).toMatchObject({ n: 1, turn: 1, ttfbMs: 100, maxGapMs: 250, chunks: 3, durationMs: 450 });
	});

	it("ensureRequest opens a request only when none is open", () => {
		const { trace, of } = setup();
		trace.startRun("faux/m");
		trace.ensureRequest("faux/m");
		trace.ensureRequest("faux/m");
		expect(of("request_start")).toHaveLength(1);
		trace.requestEnd(fauxAssistantMessage("ok"));
		trace.ensureRequest("faux/m");
		expect(of("request_start")).toHaveLength(2);
	});

	it("closes an open request as superseded and counts a retry", () => {
		const { trace, of } = setup();
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		trace.requestStart("faux/m");
		trace.requestEnd(fauxAssistantMessage("ok"));
		expect(of("request_end").map((record) => record.stopReason)).toEqual(["superseded", "stop"]);
		expect(trace.endRun()).toMatchObject({ requests: 2, retries: 1 });
	});

	it("counts provider HTTP retries reported by status", () => {
		const { trace, of } = setup();
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		trace.response(429);
		trace.response(503);
		trace.response(200);
		trace.requestEnd(fauxAssistantMessage("ok"));
		expect(of("http_error")).toHaveLength(2);
		expect(of("request_end")[0]).toMatchObject({ status: 200, httpRetries: 2 });
		expect(trace.endRun()).toMatchObject({ requests: 1, retries: 2 });
	});

	it("links runs the session retries to the run that ends the request", () => {
		const { trace } = setup();
		trace.startRun("faux/m");
		expect(trace.endRun(true)).toMatchObject({ willRetry: true, sessionRetries: 0 });
		trace.startRun("faux/m");
		expect(trace.endRun(true)).toMatchObject({ willRetry: true, sessionRetries: 1 });
		trace.startRun("faux/m");
		expect(trace.endRun()).toMatchObject({ willRetry: false, sessionRetries: 2 });
		expect(trace.describe()).toContain("2 tentativa(s) anteriores repetidas pela sessão");
		trace.startRun("faux/m");
		expect(trace.endRun()).toMatchObject({ sessionRetries: 0 });
	});

	it("records a provider error without chunks", () => {
		const { trace, clock, of } = setup(1000);
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		clock.now = 10;
		trace.requestEnd(fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }));
		expect(of("request_end")[0]).toMatchObject({ ttfbMs: null, error: "provider_error", stopReason: "error" });
		expect(trace.endRun()).toMatchObject({ errors: ["provider_error"], stalls: 0 });
	});

	it("records a stall when a gap reaches the threshold", () => {
		const { trace, clock, of } = setup(1000);
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		clock.now = 100;
		trace.chunk();
		clock.now = 1200;
		trace.chunk();
		expect(of("stall")).toEqual([expect.objectContaining({ n: 1, idleMs: 1100, phase: "mid-stream" })]);
		expect(trace.endRun()).toMatchObject({ stalls: 1 });
	});

	it("records no stall when the threshold is zero", () => {
		const { trace, clock, of } = setup(0);
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		clock.now = 100_000;
		trace.chunk();
		expect(of("stall")).toEqual([]);
	});

	it("closes the open request as aborted when the run ends", () => {
		const { trace, of } = setup();
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		expect(trace.endRun()).toMatchObject({ run: "run-1", requests: 1 });
		expect(of("request_end")[0]?.stopReason).toBe("aborted");
		expect(of("run_summary")).toHaveLength(1);
		expect(trace.endRun()).toBeUndefined();
	});

	it("counts tools, child calls and tool errors", () => {
		const { trace, clock } = setup();
		trace.startRun("faux/m");
		trace.toolStart("a");
		clock.now = 30;
		trace.toolEnd("a", "read", false);
		trace.toolStart("b");
		trace.toolEnd("b", "bash", true, "a");
		expect(trace.endRun()).toMatchObject({ tools: 2, childCalls: 1, toolErrors: 1, toolMaxMs: 30 });
	});

	it("sums reasoning metrics in the run summary", () => {
		const { trace } = setup();
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		trace.requestEnd(fauxAssistantMessage([fauxThinking("Wait, check."), fauxText("ok")]));
		expect(trace.endRun()).toMatchObject({ thinkingChars: 12, maxThinkingChars: 12, selfInterruptions: 1 });
	});
});

describe("formatTraceRecord", () => {
	it("prints one line for a finished request", () => {
		const { trace, clock, of } = setup();
		trace.startRun("faux/m");
		trace.requestStart("faux/m");
		clock.now = 100;
		trace.chunk();
		clock.now = 350;
		trace.chunk();
		trace.requestEnd(fauxAssistantMessage("ok"));
		const line = formatTraceRecord(of("request_end")[0]!);
		expect(line).toContain("#1");
		expect(line).toContain("ttfb 100ms");
		expect(line).toContain("gap 250ms");
	});
});

describe("createTraceFile", () => {
	const dirs: string[] = [];
	const tempDir = () => {
		const dir = mkdtempSync(join(tmpdir(), "ciel-trace-"));
		dirs.push(dir);
		return dir;
	};
	const record: RunTraceRecord = { ts: "2026-12-18T00:00:00.000Z", run: "r", type: "run_start", model: "faux/m" };
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("writes next to the session file", async () => {
		const dir = tempDir();
		const file = createTraceFile(() => join(dir, "s.jsonl"));
		file.write(record);
		await file.flush();
		const lines = readFileSync(join(dir, "s.trace.ndjson"), "utf8").trim().split("\n");
		expect(lines.map((line) => JSON.parse(line))).toEqual([record]);
	});

	it("writes nothing for an in-memory session", async () => {
		const dir = tempDir();
		const file = createTraceFile(() => undefined);
		file.write(record);
		await file.flush();
		expect(readdirSync(dir)).toEqual([]);
	});

	it("reports a write failure once and never rejects", async () => {
		const dir = tempDir();
		writeFileSync(join(dir, "arquivo"), "");
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const file = createTraceFile(() => join(dir, "arquivo", "s.jsonl"));
		file.write(record);
		file.write(record);
		await expect(file.flush()).resolves.toBeUndefined();
		const warnings = stderr.mock.calls.filter(([text]) => String(text).includes("s.trace.ndjson"));
		expect(warnings).toHaveLength(1);
	});

	it("links private content to a unique event across resumed runs and session switches", async () => {
		const dir = tempDir();
		let session = join(dir, "s.jsonl");
		const file = createTraceFile(() => session);
		for (const name of ["off", "first", "resumed", "other"]) {
			vi.stubEnv("CIEL_TRACE_PAYLOAD", name === "off" ? "0" : "1");
			if (name === "other") session = join(dir, "other.jsonl");
			const trace = new RunTrace({ write: file.write });
			trace.startRun("p/m");
			trace.requestStart("p/m", { name });
			expect(trace.requestEnd(fauxAssistantMessage(name))).toBe(1);
			trace.endRun();
		}
		await file.flush();
		for (const [fileName, names] of [
			["s", ["first", "resumed"]],
			["other", ["other"]],
		] as const) {
			const raw = readFileSync(join(dir, `${fileName}.trace.ndjson`), "utf8");
			expect(raw).not.toContain('"name"');
			const events = raw
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as RunTraceRecord)
				.filter((event) => event.contentId);
			const entries = readFileSync(join(dir, `${fileName}.payload.ndjson`), "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(entries.map((e) => e.contentId)).toEqual(events.map((e) => e.contentId));
			expect(entries.map((e) => e.run)).toEqual(events.map((e) => e.run));
			expect(new Set(entries.map((e) => e.contentId)).size).toBe(names.length * 2);
			expect(entries.filter((e) => e.kind === "payload").map((e) => e.payload.name)).toEqual(names);
		}
	});
});
