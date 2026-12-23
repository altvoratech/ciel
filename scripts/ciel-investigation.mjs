// Replay fixed Build investigations by default. --live requires a separate evaluation profile.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { collectEvidence, scoreAnswer } from "./ciel-investigation-score.mjs";

const { values } = parseArgs({ options: {
	live: { type: "boolean" }, profile: { type: "string" }, model: { type: "string" },
	thinking: { type: "string" }, usd: { type: "string" }, seconds: { type: "string" },
} });
const live = values.live === true;
const budget = Number(values.usd);
const seconds = live ? Number(values.seconds) : 90;
if (live) {
	assert.ok(values.profile && realpathSync(values.profile).startsWith(`${realpathSync(tmpdir())}/`), "Use --profile under $TMPDIR");
	assert.ok(!existsSync(join(values.profile, "projects")), "Use a fresh evaluation profile with no existing indexes");
	assert.match(values.model ?? "", /^[^/\s]+\/\S+$/);
	assert.match(values.thinking ?? "", /^(off|minimal|low|medium|high|xhigh|max)$/);
	assert.ok(Number.isFinite(budget) && budget > 0, "Specify a positive --usd stop threshold");
	assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 600, "Specify --seconds 1..600 per run");
} else assert.equal(Object.keys(values).length, 0, "Evaluation options require --live");
const home = mkdtempSync(join(tmpdir(), "ciel-investigation-"));
const cli = resolve("bin/ciel");
const env = { HOME: home, PATH: process.env.PATH, CIEL_CODING_AGENT_DIR: live ? realpathSync(values.profile) : home,
	CIEL_CODING_AGENT_SESSION_DIR: join(home, "sessions"), CIEL_EXECUTOR: "rust", CIEL_OFFLINE: "1" };
const model = values.model ?? "fixture/local";
const thinking = values.thinking ?? "off";
const state = "go/internal/session/state.go";
const mode = "packages/coding-agent/src/core/session/modes/ciel-mode.ts";
const session = "packages/coding-agent/src/core/session/agent-session.ts";
const sdk = "packages/coding-agent/src/core/sdk.ts";
const history = "go/internal/history/jsonl.go";
const main = "rust/crates/env/src/main.rs";
const map = (action, args) => ["ciel_map", { action, ...args }];
const grep = (pattern, path) => ["grep", { pattern, path }];
const read = (path, limit, offset = 1) => ["read", { path, limit, offset }];
function around(path, marker, limit) {
	const line = readFileSync(path, "utf8").split("\n").findIndex(value => value.includes(marker));
	assert.notEqual(line, -1, `Missing ${marker} in ${path}`);
	return read(path, limit, Math.max(1, line - 1));
}
const writing = around(session, "this.sessionManager.appendMessage(event.message)", 12);
const reading = around(history, "func (i *Index) load(", 12);
const tasks = [{ prompt: "Quem grava a sessão? Cite o arquivo." }, { prompt: "Quem lê o histórico? Cite o arquivo." }];
const writer = "AgentSession grava o JSONL via sessionManager.appendMessage em agent-session.ts.";
const reader = "O índice Go lê o histórico em go/internal/history/jsonl.go (Index.load).";
const project = {
	expect: ["build:ts", "build-daemon.mjs", "new AgentSession", "sessionId", "mod text;", "ciel-bash-view", "appendMessage", "após analisar o script"],
	claims: [/package\.json/, /scripts\/tasks\.mjs/, /sdk\.ts/, /go\/internal\/session\/state\.go/, /rust\/crates\/env/,
		/AgentSession.{0,70}(?:escreve|grava|persiste).{0,35}JSONL/i, /ciel-bash-view.{0,45}(?:breve|termina|por script)/i,
		/(?:pi-env|daemon).{0,65}(?:mapa|inventário|executor)/i, /política.{0,35}mapa.{0,25}executor.{0,45}(?:ativ|persist|sobreviv)/i,
		/não (?:executei|rodei|foram executados) testes/i],
	answer: `${writer} sdk.ts cria a sessão; go/internal/session/state.go expõe o estado. package.json define o build TS. ` +
		"scripts/tasks.mjs compila pi-env (rust/crates/env) para mapa e executor. Política, mapa e executor podem ficar ativos entre chamadas. " +
		"ciel-bash-view termina por script. Não executei testes.",
};
const inspect = [around("package.json", '"build:ts"', 5), around("scripts/tasks.mjs", '"build:native": {', 12), around("scripts/tasks.mjs", "const buildDaemon", 3), around(sdk, "new AgentSession(", 9), read(state, 21), around(main, "mod text;", 5), writing];
const cases = [
	{
		task: "Localize State em go/internal/session, seus campos JSON e os dois consumidores diretos. Cite arquivos.",
		map: [map("files", { path: "go/internal/session" }), map("impact", { path: state })],
		direct: [["find", { pattern: "*.go", path: "go/internal/session" }], grep("session\\.State", "go/internal")],
		read: read(state, 21),
		expect: ["sessionId", "messageCount", "rpc/state.go", "server/chats.go"],
		claims: [/sessionId/, /messageCount/, /sessionFile/, /model/, /rpc\/state\.go/, /server\/chats\.go/],
		answer: `${state}: sessionId, messageCount, sessionFile e model. Consumidores: rpc/state.go e server/chats.go.`,
	},
	{
		task: "Localize CielPreferences e liste os imports diretos de seu módulo no código de produção. Cite arquivos.",
		map: [map("symbols", { query: "CielPreferences" }), map("impact", { path: mode })],
		direct: [grep("class CielPreferences", "packages"), grep("from .*ciel-mode\\.ts", "packages/coding-agent/src")],
		read: around(mode, "class CielPreferences", 10),
		expect: ["class CielPreferences", "agent-session.ts", "session-manager.ts", "governance.ts", "rpc-mode.ts", "footer.ts", "ciel-delegate.ts"],
		claims: [/CielPreferences/, /ciel-mode\.ts/, /agent-session\.ts/, /session-manager\.ts/, /governance\.ts/, /rpc-mode\.ts/, /footer\.ts/, /ciel-delegate\.ts/],
		answer: "CielPreferences em ciel-mode.ts: agent-session.ts, session-manager.ts, governance.ts, rpc-mode.ts, footer.ts e ciel-delegate.ts.",
	},
	{
		task: "Identifique a cadeia de imports de sdk.ts até ciel-mode.ts. Cite arquivos na ordem.",
		map: [map("trace", { path: "packages/coding-agent/src/core/sdk.ts", to: mode })],
		direct: [grep("from .*agent-session\\.ts", "packages/coding-agent/src/core/sdk.ts"), grep("from .*ciel-mode\\.ts", session)],
		read: around(session, 'from "./modes/ciel-mode.ts"', 5),
		expect: ["agent-session.ts", "ciel-mode.ts"],
		claims: [/sdk\.ts[\s\S]+agent-session\.ts[\s\S]+ciel-mode\.ts/],
		answer: "sdk.ts → agent-session.ts → ciel-mode.ts.",
	},
	{
		task: "Onde o daemon Rust declara o módulo de leitura de texto? Cite a declaração e os dois arquivos.",
		map: [map("trace", { path: "rust/crates/env/src/main.rs", to: "rust/crates/env/src/text.rs" })],
		direct: [grep("^mod text;", "rust/crates/env/src"), ["find", { pattern: "text.rs", path: "rust/crates/env/src" }]],
		read: around(main, "mod text;", 5),
		expect: ["text.rs", "main.rs", "mod text;"],
		claims: [/main\.rs/, /mod text;/, /text\.rs/],
		answer: "main.rs declara mod text; para text.rs.",
	},
];

const extra = [
	{ ...project, strategy: "original", task: "analise o projeto ciel", steps: [around("README.md", "## Como funciona hoje", 24), ...inspect] },
	{ ...project, strategy: "guided", task: "Analise o projeto Ciel. Cite package.json, scripts/tasks.mjs, sdk.ts, go/internal/session/state.go e rust/crates/env. Quem grava JSONL? Quais processos são breves? Por que manter Env? Quais testes executou?", steps: [read("docs/ciel.md", 33), ...inspect] },
	...["solo", "delegated", "subagent"].map(strategy => {
		const intro = strategy === "solo" ? "Investigue diretamente"
			: strategy === "delegated" ? "Use ciel_delegate uma vez com duas tarefas independentes"
				: "Use subagent scout uma vez com duas tarefas independentes";
		const steps = strategy === "solo" ? [writing, reading]
			: strategy === "delegated" ? [["ciel_delegate", { tasks }]]
				: [["subagent", { agent: "scout", tasks: tasks.map(t => ({ agent: "scout", task: t.prompt })) }]];
		return {
			strategy, task: `${intro}: ${tasks.map(t => t.prompt).join(" ")}`, steps,
			expect: ["appendMessage", "Index", "os.Open"], claims: [/AgentSession.{0,70}(?:grava|escreve|persiste)/i, /history\/jsonl\.go/, /(?:índice|Index)/i],
			answer: `${writer} ${reader}`,
		};
	}),
];

let scenario;
let childEvidence;
let requests;
let idle;
let peak;
const server = createServer(async (req, res) => {
	let body = "";
	for await (const bytes of req) body += bytes;
	const { messages } = JSON.parse(body);
	const last = messages.at(-1);
	const prompt = messages.find(m => m.role === "user")?.content;
	const task = tasks.findIndex(t => t.prompt === (Array.isArray(prompt) ? prompt[0]?.text : prompt));
	const delegated = task >= 0;
	if (last.role === "tool") {
		if (delegated) {
			const call = messages.at(-2).tool_calls[0].function;
			childEvidence.push({ path: JSON.parse(call.arguments).path, text: last.content });
		}
		// Fast readers can finish between timer ticks. Their bridges are still alive here.
		peak = Math.max(peak, sample());
	} else if (!delegated) {
		idle = sample();
		peak = Math.max(peak, idle);
	}
	const steps = delegated ? [task === 0 ? writing : reading] : scenario.steps;
	const step = steps[messages.filter(m => m.role === "tool").length];
	requests++;
	const delta = { role: "assistant" };
	if (step) {
		const [name, args] = step;
		delta.tool_calls = [{ index: 0, id: `c${requests}`, type: "function", function: { name, arguments: JSON.stringify(args) } }];
	} else delta.content = delegated ? [writer, reader][task] : scenario.answer;
	const choice = { index: 0, delta, finish_reason: step ? "tool_calls" : "stop" };
	res.writeHead(200, { "Content-Type": "text/event-stream" });
	const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
	res.end(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "local", choices: [choice], usage })}\n\ndata: [DONE]\n\n`);
});

let root;
const observed = new Set();
function sample() {
	const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" })
		.trim().split("\n").map(line => line.trim().split(/\s+/));
	const family = new Set([String(root)]);
	// Repeat until stable: a descendant may have a lower pid than its parent after pid wraparound.
	for (let size = 0; size !== family.size; ) {
		size = family.size;
		for (const [pid, parent] of rows) if (family.has(parent)) family.add(pid);
	}
	let rss = 0;
	for (const [pid, , memory] of rows) {
		if (!family.has(pid)) continue;
		observed.add(pid);
		rss += Number(memory);
	}
	return Math.round(rss / 1024);
}

// Processes that still carry this run's marker escaped the run, even if no sample saw them.
function marked(marker) {
	return readdirSync("/proc").filter(pid => {
		if (!/^\d+$/.test(pid)) return false;
		try {
			return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(marker);
		} catch {
			return false;
		}
	});
}

let spent = 0;
const sessions = new Set();
// Cost recorded so far by the running parent. Delegated children count once their batch returns.
function runCost() {
	const dir = env.CIEL_CODING_AGENT_SESSION_DIR;
	if (!existsSync(dir)) return 0;
	let total = 0;
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".jsonl") || sessions.has(file)) continue;
		for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
			try {
				total += JSON.parse(line).message?.usage?.cost?.total ?? 0;
			} catch {
				// The last line may still be partial.
			}
		}
	}
	return total;
}
function content(message) {
	return message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
}

async function run(input) {
	scenario = input;
	const { strategy } = scenario;
	requests = 0;
	childEvidence = [];
	observed.clear();
	const readers = "read,ls,find,grep";
	const tools = strategy === "map" ? "read,ciel_map" : strategy === "direct" || strategy === "solo" ? readers
		: strategy === "delegated" ? `${readers},ciel_delegate`
			: strategy === "subagent" ? `${readers},subagent` : `${readers},ciel_map,ciel_delegate`;
	// A live model may warm the index through a child, invisible in the parent's tool results.
	const projects = join(env.CIEL_CODING_AGENT_DIR, "projects");
	const indexed = existsSync(projects) && readdirSync(projects).some(dir => existsSync(join(projects, dir, "map.sqlite")));
	const start = performance.now();
	const marker = `CIEL_INVESTIGATION_RUN=${randomUUID()}`;
	const [name, value] = marker.split("=");
	const child = spawn(cli, ["--offline", "--no-extensions", "--model", model, "--thinking", thinking, "--tools", tools, "-p", scenario.task],
		{ env: { ...env, [name]: value }, stdio: ["ignore", "ignore", "inherit"], timeout: seconds * 1000 });
	root = child.pid;
	idle = undefined;
	peak = 0;
	let overBudget = false;
	const timer = setInterval(() => { peak = Math.max(peak, sample()); }, 100);
	const meter = live && setInterval(() => {
		if (spent + runCost() < budget) return;
		overBudget = true;
		child.kill("SIGTERM");
	}, 1000);
	try {
		const [code] = await once(child, "exit");
		if (overBudget) throw new Error(`Stopped during ${scenario.id ?? strategy}: USD ${spent + runCost()} >= ${budget}`);
		assert.equal(code, 0);
	} finally {
		clearInterval(timer);
		if (meter) clearInterval(meter);
	}
	const elapsed = Math.round(performance.now() - start);
	await delay(100);
	const remaining = [...new Set([...[...observed].filter(pid => existsSync(`/proc/${pid}`)), ...marked(marker)])];
	assert.deepEqual(remaining, []);
	const dir = env.CIEL_CODING_AGENT_SESSION_DIR;
	const fresh = readdirSync(dir).filter(file => file.endsWith(".jsonl") && !sessions.has(file));
	assert.equal(fresh.length, 1, "Expected exactly one new persisted parent");
	sessions.add(fresh[0]);
	const transcript = readFileSync(join(dir, fresh[0]), "utf8").trim().split("\n").map(line => JSON.parse(line));
	const messages = transcript.filter(entry => entry.type === "message").map(entry => entry.message);
	const final = messages.at(-1);
	assert.equal(final.role, "assistant");
	assert.equal(final.stopReason, "stop");
	const answer = content(final);
	const results = messages.filter(m => m.role === "toolResult");
	const args = new Map(messages.filter(m => m.role === "assistant").flatMap(m =>
		m.content.filter(b => b.type === "toolCall").map(b => [b.id, b.arguments])));
	const observations = collectEvidence(results, args);
	const evidence = observations.map(e => e.read ? `${e.path}\n${e.text}` : e.text);
	const { tools: calls, errors, modelMs, usage, events } = JSON.parse(execFileSync(cli, ["metrics", transcript[0].id], { env }));
	// ciel_delegate and subagent share the batch contract, so the same checks cover the parent tool of either run.
	const delegateTool = strategy === "subagent" ? "subagent" : "ciel_delegate";
	const parent = events.find(e => e.kind === "tool" && e.tool === delegateTool);
	const children = events.filter(e => e.kind === "subagent");
	const batches = results.filter(m => m.toolName === delegateTool && !m.isError).map(m => JSON.parse(content(m)));
	if ((strategy === "delegated" || strategy === "subagent") && parent) {
		const resumed = JSON.parse(execFileSync(cli, ["state", "--continue"], { env }));
		assert.equal(resumed.sessionId, transcript[0].id);
		assert.equal(resumed.messageCount, messages.length);
		assert.equal(events.filter(e => e.tool === delegateTool && e.kind === "tool").length, 1);
		assert.equal(children.length, 2);
		assert.equal(batches.length, 1, "Expected one successful delegation");
		const [batch] = batches;
		for (const [index, event] of children.entries()) {
			assert.equal(event.parentCall, parent.call);
			assert.equal(event.task, index + 1);
			assert.equal(event.status, "ok");
			assert.equal(event.status, batch[index].status);
			assert.ok(batch[index].calls > 0 && batch[index].answer, `Task ${index + 1} made ${batch[index].calls} calls`);
			if (!live) assert.equal(batch[index].answer, [writer, reader][index]);
		}
		if (!live) {
			assert.equal(parent.usage.output, 8);
			assert.equal(parent.usage.input, 40);
			assert.equal(childEvidence.length, 2);
		}
	}
	const score = scoreAnswer(scenario, [...evidence, ...childEvidence.map(e => `${e.path}\n${e.text}`)].join("\n"), answer);
	const usedMap = results.some(m => m.toolName === "ciel_map" && !m.isError);
	const index = usedMap ? (indexed ? "warm" : "cold") : "unused";
	const chars = results.reduce((sum, m) => sum + content(m).length, 0);
	const costs = transcript.map(e => (e.message?.usage ?? e.usage)?.cost).filter(Boolean);
	const cost = live ? (costs.length && costs.every(c => c.totalFromProvider) ? "provider" : "estimate") : "fixture";
	console.log(JSON.stringify({ case: scenario.id ?? strategy, strategy, index, model, thinking, elapsed, calls, errors,
		tools: results.map(m => m.toolName), observed: scenario.expect.filter(item => !score.missing.includes(item)),
		modelMs, usage, cost, chars, childChars: live ? undefined : childEvidence.reduce((n, e) => n + e.text.length, 0), children, idle, peak, remaining, ...score,
		...(live && { answer, sources: observations.filter(e => e.read).map(e => e.path),
			...(parent && { batches, childEvidence: "unobserved" }) }) }));
	if (live) {
		spent += usage.cost.total;
		assert.ok(usage.cost.total > 0, "Cost unavailable; stopping before another session");
		if ((strategy === "delegated" || strategy === "subagent") && !parent) throw new Error("No delegation observed");
	} else {
		assert.equal(calls, scenario.steps.length);
		assert.equal(usage.input, requests * 10);
		assert.equal(usage.output, requests * 2);
		assert.equal(errors, 0);
		assert.deepEqual(score, { missing: [], omissions: [], unsupported: [] });
		if (strategy === "delegated") assert.ok(parent);
		if (strategy === "guided" || strategy === "original") assert.ok(chars < 32800);
	}
}

try {
	if (!live) {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const fixture = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", models: [{ id: "local" }] };
		writeFileSync(join(home, "models.json"), JSON.stringify({ providers: { fixture } }));
		writeFileSync(join(home, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture-only" } }));
	}
	const runs = [...extra];
	for (const [round, index] of [0, 0, 1, 2, 3].entries()) {
		const item = cases[index];
		for (const strategy of round % 2 ? ["direct", "map"] : ["map", "direct"]) {
			runs.push({ ...item, strategy, id: ["state", "mode", "sdk", "rust"][index], steps: [...item[strategy], item.read] });
		}
	}
	for (const input of runs) {
		if (live && spent >= budget) {
			console.error(`Stopped before ${input.id ?? input.strategy}: USD ${spent} >= ${budget}`);
			break;
		}
		// The subagent (scout) A/B variant needs a real model; the deterministic fixture replay skips it.
		if (!live && input.strategy === "subagent") continue;
		await run(input);
	}
} finally {
	server.close();
	rmSync(home, { recursive: true, force: true });
}
