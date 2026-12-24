// Exercise the Ciel CLI, real tools and session storage against a loopback-only model. It runs the built bundle, plus the
// Go CLI given as an argument. With --source it runs the TypeScript sources through scripts/ciel-dev.sh instead.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../packages/coding-agent/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const source = process.argv[2] === "--source";
const dev = fileURLToPath(new URL("./ciel-dev.sh", import.meta.url));
const cli = source ? [dev] : [process.execPath, join(root, manifest.bin.ciel)];
const rpc = source ? [dev, "--mode", "rpc"] : [process.execPath, join(root, manifest.exports["./rpc-entry"].import)];
const goCli = !source && process.argv[2] && resolve(process.argv[2]);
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
	CIEL_EXECUTOR: process.env.CIEL_EXECUTOR,
	PI_PACKAGE_DIR: upstream,
	PI_CODING_AGENT_DIR: upstream,
	PI_CODING_AGENT_SESSION_DIR: join(upstream, "sessions"),
};
if (source) {
	// ciel-dev.sh rebuilds the Go and Rust binaries, whose tools and caches live under the real home.
	const go = execFileSync("go", ["env", "-json", "GOCACHE", "GOMODCACHE", "GOPATH"], { encoding: "utf8" });
	Object.assign(env, JSON.parse(go), {
		PATH: process.env.PATH,
		CARGO_HOME: process.env.CARGO_HOME ?? join(homedir(), ".cargo"),
		RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), ".rustup"),
		PI_ENV_DAEMON_CACHE: process.env.PI_ENV_DAEMON_CACHE ?? join(homedir(), ".cache", "pi-env-daemon"),
	});
}

const requests = [];
const blocked = Promise.withResolvers();
const plan = "# Plano de teste\n\n## Fase 1 — Leitura\n\n1. Conferir o arquivo.";
function messageText({ content }) {
	return Array.isArray(content) ? content.map((part) => part.text).join("") : content;
}
function toolCall(name, args) {
	return {
		index: 0,
		id: `call_${requests.length}`,
		type: "function",
		function: { name, arguments: JSON.stringify(args) },
	};
}

const server = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	requests.push({ headers: request.headers, ...JSON.parse(body) });
	if (messageText(requests.at(-1).messages.at(-1)) === "Hold for abort") {
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		response.flushHeaders();
		blocked.resolve();
		return;
	}
	const delta = { role: "assistant" };
	if (messageText(requests.at(-1).messages.at(-1)) === "Generate manually") {
		delta.tool_calls = [{
			index: 0, id: `call_${requests.length}`, type: "function",
			function: { name: "write", arguments: JSON.stringify({ path: "generated", content: "unexpected" }) },
		}];
	} else if (messageText(requests.at(-1).messages.at(-1)) === "Ask with description") {
		delta.tool_calls = [
			toolCall("ask_question", {
				question: "Qual ambiente?",
				options: [
					{ label: "Produção", description: "Implanta no cluster compartilhado" },
					{ label: "Teste", description: "Sandbox efêmero e descartável" },
				],
			}),
		];
	} else if (messageText(requests.at(-1).messages.at(-1)) === "Write to env") {
		delta.tool_calls = [toolCall("bash", { command: "echo x > .env" })];
	} else if (messageText(requests.at(-1).messages.at(-1)) === "Remove tree") {
		delta.tool_calls = [toolCall("bash", { command: "rm -r out" })];
	} else if (requests.length <= 2) {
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
		delta.content = messageText(requests.at(-1).messages.at(-1)) === "Plan the test" ? plan : "smoke-ok";
	}
	const choice = { index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" };
	const event = { id: `chatcmpl-${requests.length}`, object: "chat.completion.chunk", model: "local", choices: [choice] };
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
});

async function run(args, { entry = cli, input, overrides } = {}) {
	const [command, ...prefix] = entry;
	const result = promisify(execFile)(command, [...prefix, ...args], {
		cwd,
		env: { ...env, ...overrides },
		timeout: 30000,
	});
	// Print mode reads redirected input until EOF before it starts the turn.
	result.child.stdin.end(input);
	return (await result).stdout.trim();
}

async function policyRPC(resume) {
	const [command, ...prefix] = rpc;
	const child = spawn(command, [...prefix, "--continue", "--no-extensions"], {
		cwd, env: { ...env, PATH: process.env.PATH }, timeout: 15000, stdio: ["pipe", "pipe", "inherit"],
	});
	const exit = once(child, "exit");
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const send = (command) => child.stdin.write(`${JSON.stringify(command)}\n`);
	const next = async (key) => {
		while (true) {
			const { done, value } = await lines.next();
			assert.ok(!done, `RPC closed before ${key}`);
			const event = JSON.parse(value);
			if (event.type === "response") {
				assert.equal(event.id, key, JSON.stringify(event));
				return event;
			}
			if (event.method === key) return event;
			assert.notEqual(event.method, "approval", `unexpected second review: ${key}`);
		}
	};
	const bash = (id) => send({ type: "bash", id, command: "printf approved > generated" });
	const answer = (id, decision) => send({ type: "extension_ui_response", id, decision });
	try {
		if (!resume) {
			const calls = requests.length;
			send({ type: "prompt", message: "/ask", id: "analysis" });
			assert.equal((await next("analysis")).data.disposition, "handled");
			bash("readonly");
			assert.match((await next("readonly")).error, /Read-only/);
			assert.ok(!existsSync(join(cwd, "generated")));
			send({ type: "prompt", message: "/build", id: "build" });
			assert.equal((await next("build")).data.disposition, "handled");
			assert.equal(requests.length, calls);
			bash("first");
			const dialog = await next("approval");
			assert.equal(dialog.toolName, "bash");
			assert.match(dialog.title, /Arquivo gerado/);
			assert.match(dialog.title, /npm run generate/);
 send({type:"request_ciel_mode",id:"schedule",mode:"plan"});
 assert.deepEqual((await next("schedule")).data,{cielMode:"build",pendingCielMode:"plan"});
 send({type:"get_state",id:"pending"});
 assert.equal((await next("pending")).data.pendingCielMode,"plan");
			answer(dialog.id, "refuse");
			answer(dialog.id, "approve");
			const note = await next("notify");
			assert.match(note.message, /^\/reopen [a-f0-9]{20}$/);
			assert.match((await next("first")).error, /user denied/);
 send({type:"get_state",id:"applied"});
 const applied=(await next("applied")).data;
 assert.equal(applied.cielMode,"plan");
 assert.equal(applied.pendingCielMode,undefined);
 send({type:"request_ciel_mode",id:"restore",mode:"build"});
 assert.deepEqual((await next("restore")).data,{cielMode:"build"});
 assert.equal(requests.length,calls);
			assert.ok(!existsSync(join(cwd, "generated")));
			return note.message;
		}
		bash("retry");
		assert.match((await next("retry")).error, /earlier denial/);
		send({ type: "prompt", message: resume, id: "reopen" });
		assert.equal((await next("reopen")).data.disposition, "handled");
		bash("abort");
		const pending = await next("approval");
		send({ type: "abort_bash", id: "stop" });
		answer(pending.id, "approve");
		assert.equal((await next("stop")).success, true);
		assert.equal((await next("abort")).data.cancelled, true);
		assert.ok(!existsSync(join(cwd, "generated")));
		bash("free-text");
		send({ type: "extension_ui_response", id: (await next("approval")).id, value: "approve" });
		assert.match((await next("free-text")).error, /not completed/);
		assert.ok(!existsSync(join(cwd, "generated")));
		bash("approve");
		answer((await next("approval")).id, "approve");
		assert.equal((await next("approve")).data.exitCode, 0);
		assert.equal(readFileSync(join(cwd, "generated"), "utf8"), "approved");
	} finally {
		child.stdin.end();
		assert.equal((await exit)[0], 0);
	}
}

// Drive one ask_question with per-option descriptions over an interactive RPC session.
async function askQuestionRPC() {
	const [command, ...prefix] = rpc;
	const child = spawn(
		command,
		[...prefix, "--no-session", "--no-extensions", "--model", "fixture/local", "--tools", "read,ask_question"],
		{ cwd, env: { ...env, PATH: process.env.PATH }, timeout: 15000, stdio: ["pipe", "pipe", "inherit"] },
	);
	const exit = once(child, "exit");
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const send = (command) => child.stdin.write(`${JSON.stringify(command)}\n`);
	const until = async (match, label) => {
		while (true) {
			const { done, value } = await lines.next();
			assert.ok(!done, `RPC closed before ${label}`);
			const event = JSON.parse(value);
			if (match(event)) return event;
		}
	};
	try {
		send({ type: "prompt", message: "Ask with description", id: "ask" });
		const dialog = await until((e) => e.type === "extension_ui_request" && e.method === "select", "question");
		assert.equal(dialog.kind, "question");
		assert.match(dialog.title, /Pergunta do modelo.*ambiente/);
		// The description rides with its option on the RPC wire; the free-text choice is appended last.
		assert.ok(dialog.options.some((option) => /Produção.*cluster/s.test(option)));
		assert.ok(dialog.options.at(-1).includes("Escrever outra resposta"));
		send({ type: "extension_ui_response", id: dialog.id, value: dialog.options[0] });
		await until((e) => e.type === "agent_settled", "settle");
		assert.match(messageText(requests.at(-1).messages.at(-1)), /"answer":"Produção"/);
	} finally {
		child.stdin.end();
		assert.equal((await exit)[0], 0);
	}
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
	assert.match(requests[0].messages[0].content, /You are Ciel's coding assistant/);
	assert.match(requests[2].messages.at(-1).content, /ciel-local/);
	assert.equal(readFileSync(join(cwd, "sample.txt"), "utf8"), "ciel-local");
	const sessions = readdirSync(join(profile, "sessions"), { recursive: true }).filter((file) => file.endsWith(".jsonl"));
	assert.equal(sessions.length, 1);
	assert.equal(await run([...args, "--continue", "Resume the test"]), "smoke-ok");
	assert.ok(requests[3].messages.some((message) => message.role === "assistant" && message.content === "smoke-ok"));
	execFileSync("git", ["init", "-q"], { cwd, env: { ...env, PATH: process.env.PATH } });
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { generate: "echo auto > generated" } }));
	assert.equal(await run([...args, "--no-session", "Generate manually"]), "smoke-ok");
	assert.match(messageText(requests.at(-1).messages.at(-1)), /requires interactive approval/);
	assert.ok(!existsSync(join(cwd, "generated")));
	const beforeMode = requests.length;
	assert.equal(await run([...args, "--continue", "/plan"]), "Mode: plan");
	assert.equal(await run([...args, "--continue", "/mode"]), "Mode: plan");
	assert.equal(requests.length, beforeMode);
	assert.equal(await run([...args, "--continue", "Generate manually"]), "smoke-ok");
	assert.deepEqual(requests[beforeMode].tools.map(tool => tool.function.name), ["read"]);
	const afterDenial = requests.at(-1).messages;
	assert.match(messageText(afterDenial.findLast(message => message.role === "tool")), /Read-only/);
	assert.match(messageText(afterDenial.at(-1)), /^<ciel-guardian>\nThe current policy denied/);
	assert.deepEqual(afterDenial.slice(0, requests[beforeMode].messages.length), requests[beforeMode].messages);
	assert.ok(!existsSync(join(cwd, "generated")));
	console.log("Ciel: print resumed Plan and blocked an undeclared write.");
	assert.equal(await run([...args, "--continue", "Plan the test"]), plan);
	const afterPlan = requests.length;
	assert.match(await run([...args, "--continue", "/plans"]), /Plano de teste · personal/);
	assert.equal(requests.length, afterPlan);
	assert.ok(!existsSync(join(cwd, "plan")));
	console.log("Ciel: Plan autosave preserved stdout and reopened the personal library in another process.");
	const beforeModes = requests.length;
	assert.equal(await run([...args, "--no-session", "/ask"]), "Mode: ask");
	assert.equal(await run([...args, "--no-session", "/plan"]), "Mode: plan");
	assert.equal(await run([...args, "--no-session", "/build"]), "Mode: build");
	assert.equal(await run([...args, "--continue", "/tasks"]), "No tasks on this branch.");
	assert.equal(requests.length, beforeModes);
	console.log("Ciel: direct /ask, /plan and /build print the target mode and /tasks lists the branch tasks.");
	const bashArgs = ["--model", "fixture/local", "--tools", "read,bash", "--no-extensions", "--no-session", "-p"];
	assert.equal(
		await run([...bashArgs, "Write to env"], { overrides: { PATH: process.env.PATH, CIEL_PROTECTED_PATHS: "1" } }),
		"smoke-ok",
	);
	assert.match(messageText(requests.at(-1).messages.findLast(message => message.role === "tool")), /Blocked by Ciel policy: Protected path/);
	assert.ok(!existsSync(join(cwd, ".env")));
	assert.equal(
		await run([...bashArgs, "Remove tree"], { overrides: { PATH: process.env.PATH, CIEL_PERMISSION_GATE: "1" } }),
		"smoke-ok",
	);
	assert.match(messageText(requests.at(-1).messages.at(-1)), /requires interactive approval/);
	console.log("Ciel: CIEL_PROTECTED_PATHS denied a redirect into .env and CIEL_PERMISSION_GATE held rm -r for approval.");
	await askQuestionRPC();
	console.log("Ciel: ask_question showed option descriptions over RPC and returned the chosen label.");
	const state = JSON.parse(
		await run(["--continue", "--no-extensions"], { entry: rpc, input: '{"id":"state","type":"get_state"}\n' }),
	);
	assert.equal(state.success, true);
	assert.equal(state.data.model.provider, "fixture");
	assert.equal(state.data.sessionFile, join(profile, "sessions", sessions[0]));
	const inventory = ["--no-session", "--model", "fixture/local", "/changes"];
	const changes = () => run(["--no-extensions", "-p", ...inventory], { overrides: { PATH: process.env.PATH } });
	if (env.CIEL_EXECUTOR === "rust") {
		const calls = requests.length;
		assert.match(await changes(), /Resumo Git.*Não rastreados.*sample.txt/s);
		assert.equal(requests.length, calls);
		console.log("Ciel: /changes listed the untracked file without model calls.");
	}
	if (goCli) {
		const goEnv = { ...env, PATH: dirname(process.execPath) };
		if (process.env.GOCOVERDIR) goEnv.GOCOVERDIR = process.env.GOCOVERDIR;
		const go = async (args, input) => {
			const result = promisify(execFile)(goCli, args, { cwd, env: goEnv, timeout: 35000 });
			result.child.stdin.end(input);
			return (await result).stdout.trim();
		};
		const query = (...args) => go(args);
		assert.equal(await query("--version"), manifest.version);
		const calls = requests.length;
		const resumed = JSON.parse(await query("state", "--continue"));
		assert.equal(resumed.sessionId, state.data.sessionId);
		assert.equal(resumed.sessionFile, state.data.sessionFile);
		assert.equal(resumed.messageCount, state.data.messageCount);
 assert.equal(resumed.cielMode,"plan");
		assert.deepEqual(resumed.model, { provider: "fixture", id: "local" });
		const memory = JSON.parse(await query("state"));
		assert.notEqual(memory.sessionId, resumed.sessionId);
		assert.equal(memory.sessionFile, undefined);
		assert.equal(memory.messageCount, 0);
		assert.equal(requests.length, calls);
		assert.equal(await query("prompt", "--continue", "/plans open"), plan);
		assert.equal(await query("prompt", "--continue", "/mode", "/build"), "Mode: plan\nMode: build");
		assert.equal(requests.length, calls);
		console.log("Ciel Go: RPC state and resume matched the TypeScript runtime without model calls.");
		const saved = readFileSync(resumed.sessionFile, "utf8");
		const entries = saved.trim().split("\n").slice(1).map(line => JSON.parse(line));
		const [summary] = JSON.parse(await query("history"));
		assert.equal(summary.sessionId, resumed.sessionId);
		assert.equal(summary.entries, entries.length);
		const tree = JSON.parse(await query("history", "--rebuild", summary.sessionId));
		assert.deepEqual(tree.nodes.map(({ id, parentId }) => [id, parentId]), entries.map(({ id, parentId }) => [id, parentId]));
		const report = JSON.parse(await query("metrics", "--branch", summary.leafId, summary.sessionId));
		assert.equal(report.requests, entries.filter(e => e.message?.role === "assistant").length);
		assert.equal(report.tools, entries.filter(e => e.message?.role === "toolResult").length);
		assert.equal(report.decisions.deny, 1);
		assert.doesNotMatch(JSON.stringify(report), /ciel-only|smoke-ok|sample.txt|Generate manually/);
		const html = await query("prompt", "--continue", "/digest");
		assert.match(html, /^Digest salvo em: .*\.html$/);
		assert.ok(html.startsWith(`Digest salvo em: ${join(profile, "projects")}`), html);
		const viewer = readFileSync(html.slice("Digest salvo em: ".length), "utf8");
		// The conversation travels base64-encoded; nothing private leaks into the raw HTML.
		assert.doesNotMatch(viewer, /smoke-ok|sample.txt|Generate manually/);
		assert.match(viewer, /digest-panel/);
		assert.match(viewer, /Content-Security-Policy/);
		const marker = '<script id="session-data" type="application/json">';
		const start = viewer.indexOf(marker) + marker.length;
		const payload = JSON.parse(Buffer.from(viewer.slice(start, viewer.indexOf("</script>", start)), "base64").toString("utf8"));
		assert.equal(payload.header.id, resumed.sessionId);
		assert.equal(payload.entries.length, entries.length);
		assert.equal(payload.leafId, summary.leafId);
		const digest = payload.digest;
		assert.equal(digest.steps, report.requests);
		assert.equal(digest.calls, report.tools);
		assert.deepEqual(digest.usage, report.usage);
		assert.match(payload.downloads.markdown, /Run the test.*smoke-ok.*Resume the test/s);
		assert.deepEqual(JSON.parse(payload.downloads.json), digest);
		const tsHtml = await run([...args, "--continue", "/digest"]);
		assert.match(tsHtml, /^Digest salvo em: .*\.html$/);
		const direct = await query("digest", "--html", "--dir", cwd);
		assert.equal(readFileSync(direct, "utf8"), viewer);
		assert.equal(requests.length, calls);
		assert.equal(readFileSync(resumed.sessionFile, "utf8"), saved);
		console.log("Ciel Go: digest and /digest matched the saved session without model calls.");
		await go(["memory", "set", "build"], "project-note-123");
		assert.deepEqual(JSON.parse(await query("memory", "list")), ["build"]);
		assert.equal(requests.length, calls);
		console.log("Ciel Go: SQLite and the runtime agree on ancestry, model requests, tools and policy.");
		if (env.CIEL_EXECUTOR === "rust") {
			goEnv.PATH = process.env.PATH;
			assert.equal(await query("prompt", ...inventory), await changes());
			goEnv.PATH = dirname(process.execPath);
			assert.equal(requests.length, calls);
			console.log("Ciel: print and Go RPC inventories matched without model calls.");
		}
		const reply = await query("prompt", "--continue", "First Go turn", "Second Go turn");
		assert.equal(reply, "smoke-ok\nsmoke-ok");
		assert.equal(requests.length, calls + 2);
		assert.ok(requests.at(-1).messages.map(messageText).includes("First Go turn"));
		assert.equal(messageText(requests.at(-1).messages.at(-1)), "Second Go turn");
		assert.ok(!JSON.stringify(requests.at(-1).messages).includes("project-note-123"));
		const events = (await query("prompt", "--json", "--no-session", "--model", "fixture/local", "Stream"))
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.equal(events.at(-1).type, "agent_settled");
		assert.ok(events.some((event) => event.assistantMessageEvent?.delta === "smoke-ok"));
		assert.ok(events.every((event) => event.type !== "response"));
		assert.ok(!requests.at(-1).messages.map(messageText).includes("First Go turn"));
		if (process.platform !== "win32") {
			const pending = promisify(execFile)(goCli, ["prompt", "--continue", "Hold for abort", "Must not run"], {
				cwd,
				env: goEnv,
				timeout: 15000,
			});
			await Promise.race([blocked.promise, pending]);
			assert.equal(pending.child.kill("SIGINT"), true);
			await assert.rejects(pending, { code: 130 });
			assert.equal(requests.length, calls + 4);
		}
		const after = JSON.parse(await query("state", "--continue"));
		assert.equal(after.sessionId, resumed.sessionId);
		assert.equal(after.sessionFile, resumed.sessionFile);
		assert.ok(after.messageCount >= resumed.messageCount + 4);
		assert.ok(JSON.parse(await query("metrics")).requests >= report.requests + 2);
		await query("history", "--rebuild");
		assert.equal(JSON.parse(await query("memory", "get", "build")), "project-note-123");
		await query("prompt", "--no-session", "--model", "fixture/local", "--memory", "build", "Use my note");
		assert.match(messageText(requests.at(-1).messages.at(-1)), /^Project note \(context\): .*project-note-123.*Use my note/s);
		await query("memory", "delete", "build");
		await assert.rejects(query("prompt", "--memory", "build", "Missing note"), { code: 1, stderr: /nota não encontrada/ });
		assert.deepEqual(JSON.parse(await query("memory", "list")), []);
		assert.equal(JSON.parse(await query("history")).length, 1);
		console.log("Ciel Go: only an explicitly selected project note reached the model.");
		console.log("Ciel Go: consecutive turns, JSONL events and session recovery passed.");
		provider.models.push({ id: "alternate" });
		writeFileSync(join(profile, "models.json"), JSON.stringify({ providers: { fixture: provider } }));
		const flags = ["--model", "fixture/alternate", "--no-session", "--no-extensions", "-p", "Model selection"];
		assert.equal(await query(...flags), "smoke-ok");
		assert.equal(requests.at(-1).model, "alternate");
		assert.equal(messageText(requests.at(-1).messages.at(-1)), "Model selection");
		console.log("Ciel Go: terminal CLI received the selected model and prompt.");
		assert.equal(await query("prompt", "--no-session", "--model", "fixture/local", "Generate manually"), "smoke-ok");
		assert.match(messageText(requests.at(-1).messages.at(-1)), /requires interactive approval/);
		assert.ok(!existsSync(join(cwd, "generated")));
	}
	await policyRPC(await policyRPC());
	console.log("Ciel: headless block, RPC refusal, duplicate response, resume, reopen, abort and approval passed.");
	assert.deepEqual(readdirSync(upstream), ["auth.json"]);
	assert.equal(JSON.parse(readFileSync(join(upstream, "auth.json"), "utf8")).fixture.key, "pi-only");
	console.log("Ciel: CLI, updates, isolated credentials, tool calls, session persistence and RPC resume passed.");
} finally {
	server.close();
	rmSync(home, { recursive: true, force: true });
}
