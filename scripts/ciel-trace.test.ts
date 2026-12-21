import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const script = join(import.meta.dirname, "ciel-trace.ts");
const ts = "2026-12-21T00:00:00.000Z";

function lines(values: unknown[]): string {
	return values.map((value) => `${JSON.stringify(value)}\n`).join("");
}

function trace(dir: string, args: string[]): string {
	return execFileSync(process.execPath, [script, ...args, join(dir, "s.jsonl")], { encoding: "utf8" });
}

test("prints each request's new messages and its response with --content", () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-content-"));
	try {
		const request = (n: number) => ({
			ts,
			run: `r${n}`,
			contentId: `p${n}`,
			type: "request_start",
			n: 1,
			turn: n,
			model: "p/m",
		});
		const end = (n: number) => ({
			ts,
			run: `r${n}`,
			contentId: `a${n}`,
			type: "request_end",
			n: 1,
			turn: n,
			ttfbMs: 1,
			durationMs: 2,
			chunks: 1,
			maxGapMs: 0,
			httpRetries: 0,
			stopReason: "stop",
		});
		writeFileSync(
			join(dir, "s.trace.ndjson"),
			lines([{ ts, run: "r", type: "run_start", model: "p/m" }, request(1), end(1), request(2), end(2)]),
		);
		const developer = { role: "developer", content: [{ type: "input_text", text: "Responda CIEL_EXT_OK." }] };
		const user = { role: "user", content: [{ type: "input_text", text: "Faça a verificação." }] };
		const toolCall = { type: "function_call", name: "bash", arguments: '{"command":"git status"}' };
		writeFileSync(
			join(dir, "s.payload.ndjson"),
			lines([
				{ run: "r1", contentId: "p1", kind: "payload", payload: { input: [developer, user] } },
				{
					run: "r1",
					contentId: "a1",
					kind: "response",
					response: {
						role: "assistant",
						content: [{ type: "toolCall", id: "c", name: "bash", arguments: { command: "git status" } }],
					},
				},
				{
					run: "r2",
					contentId: "p2",
					kind: "payload",
					payload: {
						input: [developer, user, toolCall, { type: "function_call_output", output: "?? e" }],
					},
				},
				{
					run: "r2",
					contentId: "a2",
					kind: "response",
					response: { role: "assistant", content: [{ type: "text", text: "CIEL_EXT_OK" }] },
				},
			]),
		);

		const output = trace(dir, ["--content"]);
		assert.match(
			output,
			/#1 → p\/m[^\n]*\n {6}▸ developer: Responda CIEL_EXT_OK\.\n {6}▸ user: Faça a verificação\./,
		);
		assert.match(output, /#1 stop[^\n]*\n {6}◂ toolCall: bash \{"command":"git status"\}/);
		// The second request only adds the tool result; the call already printed as the first response.
		assert.match(output, /#1 → p\/m[^\n]*\n {6}▸ tool result: \?\? e\n[^ ]/);
		assert.match(output, /#1 stop[^\n]*\n {6}◂ texto: CIEL_EXT_OK/);
		assert.doesNotMatch(trace(dir, []), /▸|◂/);
		assert.doesNotMatch(trace(dir, ["--content", "--run", "r2"]), /◂ toolCall/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("renders private tools, decisions, provider formats and Pi spans without terminal injection", () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-tools-"));
	try {
		const base = { ts, run: "r" };
		const tool = { name: "mcp__test", toolCallId: "call" };
		writeFileSync(
			join(dir, "s.trace.ndjson"),
			lines([
				{ ...base, type: "run_start", model: "p/m", capture: true, contentId: "u" },
				{ ...base, type: "request_start", n: 1, contentId: "p", model: "p/m", turn: 1 },
				{ ...base, type: "tool_start", ...tool, contentId: "a" },
				{ ...base, type: "decision", ...tool, status: "approved" },
				{ ...base, type: "tool", ...tool, ms: 2, contentId: "t" },
				{
					...base,
					type: "model_telemetry",
					n: 1,
					spans: [
						{
							name: "pi.ai.request",
							id: "1",
							startedMs: 0,
							endedMs: 3,
							status: { status: "ok" },
							links: [],
							events: [{ name: "pi.ai.first_chunk", timeMs: 1 }],
						},
					],
				},
				{ ...base, type: "compaction", phase: "end", reason: "manual" },
				{ ...base, type: "request_start", n: 2, contentId: "g", model: "g/m", turn: 2 },
				{ ...base, type: "request_end", n: 2, contentId: "e", stopReason: "error" },
			]),
		);
		writeFileSync(
			join(dir, "s.payload.ndjson"),
			lines([
				{
					...base,
					contentId: "u",
					kind: "input",
					prompt: "original",
					extensions: [{ path: "prompt-probe.ts", text: "CIEL_EXT_OK" }],
				},
				{
					...base,
					contentId: "p",
					kind: "payload",
					payload: {
						messages: [
							{ role: "system", content: "Qwen" },
							{ role: "user", content: "private" },
						],
					},
				},
				{ ...base, contentId: "a", kind: "arguments", args: { query: "private" } },
				{
					...base,
					contentId: "t",
					kind: "result",
					result: { content: [{ text: `output\n${"x".repeat(180)}END\u001b[2J` }] },
				},
				{
					...base,
					contentId: "g",
					kind: "payload",
					payload: {
						systemInstruction: { parts: [{ text: "Gemini" }] },
						contents: [{ role: "user", parts: [{ text: "hello" }] }],
					},
				},
				{
					...base,
					contentId: "e",
					kind: "response",
					response: { content: [{ type: "thinking", thinking: "summary" }], errorMessage: "private error" },
				},
			]),
		);
		const full = trace(dir, ["--content", "--full"]);
		for (const item of [
			"original",
			"prompt-probe.ts",
			"Qwen",
			"private",
			"approved",
			"mcp__test",
			"output",
			"END",
			"pi.ai.first_chunk",
			"compactação",
			"Gemini",
			"hello",
			"summary",
			"private error",
		])
			assert.ok(full.includes(item), item);
		assert.doesNotMatch(full, /\x1b/);
		assert.doesNotMatch(trace(dir, ["--content"]), /END/);
		assert.doesNotMatch(trace(dir, ["--json"]), /private|original|output/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("follows a delayed commit without losing or repeating a partial record", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-late-"));
	const path = join(dir, "s.trace.ndjson");
	const child = spawn(process.execPath, [script, "--follow", "--content", path]);
	let output = "";
	child.stdout.on("data", (data) => {
		output += data;
	});
	try {
		writeFileSync(path, lines([{ ts, run: "late", type: "run_start", model: "m" }]));
		writeFileSync(
			join(dir, "s.payload.ndjson"),
			lines([
				{
					run: "late",
					kind: "payload",
					contentId: "late",
					payload: { messages: [{ role: "user", content: "DELAYED" }] },
				},
			]),
		);
		appendFileSync(
			path,
			JSON.stringify({ ts, run: "late", type: "request_start", model: "m", turn: 1, n: 1, contentId: "late" }),
		);
		await delay(2200);
		assert.doesNotMatch(output, /DELAYED/);
		appendFileSync(path, "\n");
		for (let i = 0; i < 30 && !output.includes("DELAYED"); i++) await delay(100);
		assert.equal(output.match(/DELAYED/g)?.length, 1);
	} finally {
		if (child.exitCode === null) {
			const exit = once(child, "exit");
			child.kill();
			await exit;
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

test("keeps a live session pinned while another session starts", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-pinned-"));
	const file = join(dir, "first.trace.ndjson");
	const event = (run: string) => lines([{ ts, run, type: "run_start", model: "p/m", pid: process.pid }]);
	writeFileSync(file, event("first"));
	const child = spawn(process.execPath, [script, "--follow"], {
		env: { ...process.env, CIEL_CODING_AGENT_SESSION_DIR: dir },
	});
	let output = "";
	child.stdout.on("data", (data) => {
		output += data;
	});
	try {
		for (let i = 0; i < 40 && !output.includes("first"); i++) await delay(100);
		assert.match(output, /first/);
		writeFileSync(join(dir, "second.trace.ndjson"), event("second"));
		await delay(700);
		appendFileSync(file, event("third"));
		for (let i = 0; i < 40 && !output.includes("third"); i++) await delay(100);
		assert.match(output, /third/);
		assert.doesNotMatch(output, /second/);
	} finally {
		if (child.exitCode === null) {
			const exit = once(child, "exit");
			child.kill();
			await exit;
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

test("finds a session by the first characters of its id", () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-id-"));
	try {
		for (const id of ["01a29995-f622", "01a29996-aaaa"]) {
			writeFileSync(join(dir, `2026-12-21T17-11-11-651Z_${id}.jsonl`), "");
			writeFileSync(
				join(dir, `2026-12-21T17-11-11-651Z_${id}.trace.ndjson`),
				lines([{ ts, run: id, type: "run_start", model: "p/m" }]),
			);
		}
		const run = (id: string) =>
			spawnSync(process.execPath, [script, id], {
				encoding: "utf8",
				env: { ...process.env, CIEL_CODING_AGENT_SESSION_DIR: dir },
			});
		assert.match(run("01a29995").stdout, /run 01a29995-f622/);
		assert.match(run("01a2999").stderr, /matches 2 sessions/);
		assert.match(run("01a29997").stderr, /No session 01a29997/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("explains how to capture content when the payload file is missing", () => {
	const dir = mkdtempSync(join(tmpdir(), "ciel-trace-missing-"));
	try {
		writeFileSync(join(dir, "s.trace.ndjson"), lines([{ ts, run: "r", type: "run_start", model: "p/m" }]));
		const result = spawnSync(process.execPath, [script, "--content", join(dir, "s.jsonl")], { encoding: "utf8" });
		assert.equal(result.status, 0);
		assert.match(result.stdout, /run r · p\/m/);
		assert.match(result.stderr, /npm run dev:trace/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
