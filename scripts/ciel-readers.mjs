// Run after make ciel-offline. Add --tui to exercise a real terminal with tmux.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const home = mkdtempSync(join(tmpdir(), "ciel-readers-"));
const cwd = join(home, "project");
const profile = join(home, "profile");
const cli = resolve(".artifacts/ciel");
const env = { HOME: home, PATH: process.env.PATH, CIEL_CODING_AGENT_DIR: profile, CIEL_OFFLINE: "1", CIEL_GO_READERS: "1" };
const run = async (...args) => (await promisify(execFile)(cli, args, { cwd, env, timeout: 30000 })).stdout.trim();
const requests = [];
let stage = 0;
let id;
const server = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	const { messages, tools } = JSON.parse(body);
	const delta = { role: "assistant" };
	if (stage === 1 || stage === 2) {
		const name = stage === 1 ? "ciel_history" : "ciel_metrics";
		const args = stage === 1 ? { limit: 1 } : { sessionId: id };
		delta.tool_calls = [{ index: 0, id: `call_${requests.length}`, type: "function",
			function: { name, arguments: JSON.stringify(args) } }];
	} else {
		delta.content = stage ? "readers-ok" : "private-seed";
	}
	const hints = messages.flatMap(({ content }) =>
		(typeof content === "string" ? content : "").match(/Available tools for this analysis: [^.]+/g) ?? []);
	const readers = (tools ?? []).filter(tool => ["ciel_history", "ciel_metrics"].includes(tool.function.name))
		.sort((a, b) => a.function.name.localeCompare(b.function.name));
	requests.push({ names: (tools ?? []).map(tool => tool.function.name), readers, last: messages.at(-1).content, hints });
	stage++;
	const choice = { index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" };
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.end(`data: ${JSON.stringify({ id: `chatcmpl-${requests.length}`, object: "chat.completion.chunk", model: "local", choices: [choice] })}\n\ndata: [DONE]\n\n`);
});

async function verify() {
	const [first, history, metrics] = requests.slice(-3);
	assert.ok(first.names.includes("ciel_history") && first.names.includes("ciel_metrics"), first.names.join(","));
	assert.ok(!first.names.includes("bash") && !first.names.includes("write"));
	for (const request of [first, history, metrics]) {
		assert.equal(request.hints.length, 1);
		assert.match(request.hints[0], /ciel_history/);
		assert.match(request.hints[0], /ciel_metrics/);
		assert.doesNotMatch(request.hints[0], /bash|write|tasklist|ask_question/);
	}
	console.log(first.hints[0]);
	assert.doesNotMatch(history.last + metrics.last, /private-seed/);
	const sessions = JSON.parse(history.last);
	assert.equal(sessions.length, 1);
	assert.equal(sessions[0].sessionId, id);
	const report = JSON.parse(metrics.last);
	assert.ok(report.requests >= 1);
	assert.equal(report.events, null);
	const expected = JSON.parse(await run("metrics", id));
	// The final model reply and the metrics tool result were saved after the query.
	assert.equal(report.requests, expected.requests - 1);
	assert.equal(report.tools, expected.tools - 1);
	assert.equal(report.session, expected.session);
	console.log(`Análise: ${sessions.length} session, ${report.requests} requests, ${report.tools} tools`);
}

try {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	mkdirSync(cwd);
	mkdirSync(profile);
	const fixture = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", models: [{ id: "local" }] };
	writeFileSync(join(profile, "models.json"), JSON.stringify({ providers: { fixture } }));
	writeFileSync(join(profile, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "local" } }));
	// Compare the actual provider declarations, not the model's description of its tools.
	const probe = async (flag, ...args) => {
		stage = 0;
		const result = promisify(execFile)(cli, ["--offline", "--no-extensions", "--model", "fixture/local", ...args, "-p", "probe"], {
			cwd, env: { ...env, CIEL_GO_READERS: flag, CIEL_CODING_AGENT_SESSION_DIR: join(home, "probes") }, timeout: 30000,
		});
		result.child.stdin.end();
		assert.equal((await result).stdout.trim(), "private-seed");
		return requests.at(-1).readers;
	};
	const automatic = await probe("1");
	assert.deepEqual(automatic.map(t => t.function.name), ["ciel_history", "ciel_metrics"]);
	assert.deepEqual(await probe("1", "--tools", "+ciel_history,+ciel_metrics"), automatic);
	assert.deepEqual(await probe(undefined), []);
	assert.deepEqual(await probe("0"), []);
	assert.deepEqual(await probe("1", "--tools", "-ciel_metrics"), [automatic[0]]);
	assert.deepEqual(await probe("1", "--tools", "-ciel_history"), [automatic[1]]);
	assert.deepEqual(await probe("1", "--tools", "read,bash"), []);
	assert.deepEqual(await probe("1", "--no-tools"), []);
	assert.deepEqual(await probe("1", "--no-session"), []);
	writeFileSync(join(profile, "settings.json"), JSON.stringify({ defaultTools: ["+ciel_history", "+ciel_metrics"] }));
	assert.deepEqual(await probe("1"), automatic);
	writeFileSync(join(profile, "settings.json"), "{}");
	// The package path points to a temporary checkout with no reader binary, then a malformed one.
	const packageDir = join(home, "packages/coding-agent");
	mkdirSync(join(home, "packages"));
	symlinkSync(resolve("packages/coding-agent"), packageDir, "dir");
	const artifacts = join(home, ".artifacts");
	mkdirSync(artifacts);
	for (const missing of [true, false]) {
		if (!missing) writeFileSync(join(artifacts, "ciel-readers"), "#!/bin/sh\necho '{}'\n", { mode: 0o700 });
		stage = 0;
		const result = promisify(execFile)(cli, ["--offline", "--no-extensions", "--model", "fixture/local", "-p", "probe"], {
			cwd, env: { ...env, CIEL_PACKAGE_DIR: packageDir, CIEL_CODING_AGENT_SESSION_DIR: join(home, "probes") }, timeout: 30000,
		});
		result.child.stdin.end();
		const { stdout, stderr } = await result;
		assert.equal(stdout.trim(), "private-seed");
		assert.deepEqual(requests.at(-1).readers, []);
		assert.match(stderr, /Leitores Go indisponíveis/);
		assert.ok(requests.at(-1).names.includes("read"));
	}
	console.log(`Declarações dos leitores: ${Buffer.byteLength(JSON.stringify(automatic))} bytes JSON, idênticas via variável, --tools e defaultTools`);
	stage = 0;
	assert.equal(await run("prompt", "--model", "fixture/local", "Older"), "private-seed");
	stage = 0;
	assert.equal(await run("prompt", "--model", "fixture/local", "Seed"), "private-seed");
	assert.equal(JSON.parse(await run("history")).length, 2);
	id = JSON.parse(await run("history"))[0].sessionId;
	assert.match(await run("prompt", "--continue", "/ciel modo analise"), /Análise/);
	assert.equal(await run("prompt", "--continue", "Analise a sessão mais recente"), "readers-ok");
	await verify();
	if (process.argv.includes("--tui")) {
		const tmux = (...args) => execFileSync("tmux", ["-L", `readers-${process.pid}`, ...args], { cwd, env, encoding: "utf8" });
		stage = 1;
		tmux("new-session", "-d", "-x", "120", "-y", "40", cli, "--offline", "--no-extensions", "--continue", "--model", "fixture/local");
		try {
			await delay(3000);
			tmux("send-keys", "Análise: confira as métricas", "Enter");
			await delay(4000);
			const pane = tmux("capture-pane", "-p");
			assert.equal(stage, 4, pane);
			assert.match(pane, /readers-ok/);
			await verify();
		} finally {
			tmux("kill-server");
		}
	}
} finally {
	server.close();
	rmSync(home, { recursive: true, force: true });
}
