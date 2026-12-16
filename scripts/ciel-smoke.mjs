// Exercise the built Ciel CLI, real tools and session storage against a loopback-only model.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../packages/coding-agent/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const cli = join(root, manifest.bin.ciel);
const rpc = join(root, manifest.exports["./rpc-entry"].import);
const home = mkdtempSync(join(tmpdir(), "ciel-smoke-"));
const cwd = join(home, "project");
const profile = join(home, ".ciel", "agent");
const upstream = join(home, ".pi", "agent");
const env = {
	HOME: home,
	USERPROFILE: home,
	SystemRoot: process.env.SystemRoot,
	PATH: "",
	CIEL_OFFLINE: "1",
	PI_PACKAGE_DIR: upstream,
	PI_CODING_AGENT_DIR: upstream,
	PI_CODING_AGENT_SESSION_DIR: join(upstream, "sessions"),
};

const requests = [];
const server = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	requests.push({ headers: request.headers, ...JSON.parse(body) });
	const delta = { role: "assistant" };
	if (requests.length <= 2) {
		const writing = requests.length === 1;
		const args = writing ? { path: "sample.txt", content: "ciel-local" } : { path: "sample.txt" };
		delta.tool_calls = [
			{
				index: 0,
				id: `call_${requests.length}`,
				type: "function",
				function: { name: writing ? "write" : "read", arguments: JSON.stringify(args) },
			},
		];
	} else {
		delta.content = "smoke-ok";
	}
	const choice = { index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" };
	const event = { id: `chatcmpl-${requests.length}`, object: "chat.completion.chunk", model: "local", choices: [choice] };
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
});

async function run(args, { entry = cli, input, overrides } = {}) {
	const result = promisify(execFile)(process.execPath, [entry, ...args], {
		cwd,
		env: { ...env, ...overrides },
		timeout: 30000,
	});
	// Print mode reads redirected input until EOF before it starts the turn.
	result.child.stdin.end(input);
	return (await result).stdout.trim();
}

try {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	mkdirSync(cwd);
	for (const [dir, key] of [
		[profile, "ciel-only"],
		[upstream, "pi-only"],
	]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key } }));
	}
	const provider = {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		api: "openai-completions",
		models: [{ id: "local" }],
	};
	writeFileSync(join(profile, "models.json"), JSON.stringify({ providers: { fixture: provider } }));
	assert.equal(await run(["--version"]), manifest.version);
	assert.match(await run(["--help"]), /^ciel /);
	assert.match(await run(["update", "--self"], { overrides: { CIEL_OFFLINE: undefined } }), /altvoratech\/ciel/);
	// Even with a release channel and --force, the workspace name belongs to Pi on npm.
	await assert.rejects(
		run(["update", "--self", "--force"], {
			overrides: {
				CIEL_OFFLINE: undefined,
				CIEL_VERSION_URL: `http://127.0.0.1:${server.address().port}/latest`,
			},
		}),
		{ code: 1, stderr: /CIEL_SELF_UPDATE_COMMAND.*altvoratech\/ciel/ },
	);
	const args = ["--model", "fixture/local", "--tools", "read,write", "--no-extensions", "-p"];
	assert.equal(await run([...args, "Run the test"]), "smoke-ok");
	assert.equal(requests.length, 3);
	assert.equal(requests[0].headers.authorization, "Bearer ciel-only");
	assert.match(requests[0].headers["user-agent"], /^ciel\//);
	assert.match(requests[0].messages[0].content, /inside Ciel/);
	assert.match(requests[2].messages.at(-1).content, /ciel-local/);
	assert.equal(readFileSync(join(cwd, "sample.txt"), "utf8"), "ciel-local");
	const sessions = readdirSync(join(profile, "sessions"), { recursive: true }).filter((file) => file.endsWith(".jsonl"));
	assert.equal(sessions.length, 1);
	assert.equal(await run([...args, "--continue", "Resume the test"]), "smoke-ok");
	assert.ok(requests[3].messages.some((message) => message.role === "assistant" && message.content === "smoke-ok"));
	const state = JSON.parse(
		await run(["--continue", "--no-extensions"], { entry: rpc, input: '{"id":"state","type":"get_state"}\n' }),
	);
	assert.equal(state.success, true);
	assert.equal(state.data.model.provider, "fixture");
	assert.equal(state.data.sessionFile, join(profile, "sessions", sessions[0]));
	assert.deepEqual(readdirSync(upstream), ["auth.json"]);
	assert.equal(JSON.parse(readFileSync(join(upstream, "auth.json"), "utf8")).fixture.key, "pi-only");
	console.log("Ciel: CLI, updates, isolated credentials, tool calls, session persistence and RPC resume passed.");
} finally {
	server.close();
	rmSync(home, { recursive: true, force: true });
}
