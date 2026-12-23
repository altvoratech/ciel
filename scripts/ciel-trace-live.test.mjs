import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

// Explicit integration check: dev builds the native executor. Never use a user's model, sessions or keys.
test(
	"dev:trace and trace:live share a session without a path",
	{ skip: process.env.CIEL_TEST_DEV_TRACE !== "1", timeout: 120000 },
	async (t) => {
		const home = mkdtempSync(join(tmpdir(), "ciel-live-"));
		const sessions = join(home, "sessions");
		const env = {
			PATH: process.env.PATH,
			HOME: home,
			CIEL_CODING_AGENT_DIR: home,
			CIEL_CODING_AGENT_SESSION_DIR: sessions,
			CIEL_OFFLINE: "1",
			RUSTUP_HOME: process.env.RUSTUP_HOME ?? `${process.env.HOME}/.rustup`,
			CARGO_HOME: process.env.CARGO_HOME ?? `${process.env.HOME}/.cargo`,
			GOCACHE: process.env.GOCACHE ?? `${process.env.HOME}/.cache/go-build`,
			GOPATH: process.env.GOPATH ?? `${process.env.HOME}/go`,
			TERM: "xterm-256color",
			SHELL: "/bin/bash",
			LANG: "C.UTF-8",
		};
		const requests = [];
		const server = createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += chunk;
			const { messages } = JSON.parse(body);
			requests.push(messages);
			const { content, role } = messages.at(-1);
			const useTools =
				role === "user" &&
				(Array.isArray(content) ? content.some((part) => part.text === "TOOLS") : content === "TOOLS");
			const delta = useTools
				? {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "read_test",
								type: "function",
								function: { name: "read", arguments: JSON.stringify({ path: "package.json", limit: 1 }) },
							},
							{
								index: 1,
								id: "bash_test",
								type: "function",
								function: { name: "bash", arguments: JSON.stringify({ command: "printf BASH_TRACE_OK" }) },
							},
						],
					}
				: { role: "assistant", content: `TRACE_OK_${requests.length}` };
			const event = {
				id: `chatcmpl-${requests.length}`,
				object: "chat.completion.chunk",
				model: "local",
				choices: [{ index: 0, delta, finish_reason: useTools ? "tool_calls" : "stop" }],
				usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
			};
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		t.after(async () => {
			if (process.env.CIEL_TEST_TRACE_TMUX === "1")
				await promisify(execFile)("tmux", ["-S", join(home, "tmux.sock"), "kill-session", "-t", "logger"], {
					env,
				}).catch(() => {});
			server.close();
			rmSync(home, { recursive: true, force: true });
		});
		writeFileSync(join(home, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture" } }));
		writeFileSync(
			join(home, "models.json"),
			JSON.stringify({
				providers: {
					fixture: {
						baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
						api: "openai-completions",
						models: [{ id: "local" }],
					},
				},
			}),
		);
		const run = promisify(execFile);
		const cli = async (...args) => {
			const p = run(
				"npm",
				[
					"run",
					"dev:trace",
					"--",
					"--model",
					"fixture/local",
					"--no-extensions",
					"--tools",
					"read,bash",
					"-p",
					...args,
				],
				{ env, timeout: 45000 },
			);
			p.child.stdin.end();
			return (await p).stdout;
		};
		const wait = async (read, expected) => {
			for (let i = 0; i < 200; i++) {
				const text = await read();
				if (expected.test(text)) return text;
				await delay(100);
			}
			assert.match(await read(), expected);
		};
		const reader = spawn("npm", ["run", "trace:live"], { env, detached: true });
		let output = "";
		for (const stream of [reader.stdout, reader.stderr])
			stream.on("data", (data) => {
				output += data;
			});
		t.after(() => {
			if (reader.exitCode === null) process.kill(-reader.pid, "SIGTERM");
		});
		await wait(() => output, /Aguardando/);
		assert.match(await cli("TRACE_INPUT"), /TRACE_OK_1/);
		await wait(() => output, /◂ texto: TRACE_OK_1/);
		assert.match(output, /▸ user: TRACE_INPUT/);
		assert.match(output, /pi.ai.request/);
		assert.match(output, /pi.ai.first_chunk/);
		t.diagnostic(
			output
				.split("\n")
				.filter((line) => /▸ user:|pi.ai.request |pi.ai.first_chunk|◂ texto:/.test(line))
				.join("\n"),
		);
		assert.match(await cli("--continue", "TOOLS"), /TRACE_OK_3/);
		await wait(() => output, /◂ texto: TRACE_OK_3/);
		assert.match(output, /chamada · read/);
		assert.match(output, /chamada · bash/);
		assert.match(output, /resultado: BASH_TRACE_OK/);
		assert.doesNotMatch(output, /tool result: BASH_TRACE_OK|argumentos: .*printf BASH_TRACE_OK/);
		assert.equal(output.match(/◂ texto: TRACE_OK_1/g)?.length, 1);
		const files = readdirSync(sessions);
		const trace = files.find((file) => file.endsWith(".trace.ndjson"));
		assert.doesNotMatch(readFileSync(join(sessions, trace), "utf8"), /TRACE_INPUT|BASH_TRACE_OK|TRACE_OK_/);
		assert.match(await cli("--no-session", "DISCARD"), /TRACE_OK_4/);
		assert.deepEqual(readdirSync(sessions), files);
		const late = await run("npm", ["run", "trace", "--", "--content", "--full"], { env });
		assert.match(late.stdout, /TRACE_OK_1/);
		assert.match(late.stdout, /TRACE_OK_3/);
		assert.doesNotMatch(late.stdout, /DISCARD/);
		if (process.env.CIEL_TEST_TRACE_TMUX !== "1") return;
		const socket = join(home, "tmux.sock");
		const tmux = async (...args) => (await run("tmux", ["-f", "/dev/null", "-S", socket, ...args], { env })).stdout;
		await tmux("new-session", "-d", "-s", "logger", "-x", "220", "-y", "45", "/bin/bash", "--noprofile", "--norc");
		await tmux("set-option", "-t", "logger", "mouse", "on");
		await tmux("split-window", "-h", "-t", "logger", "/bin/bash", "--noprofile", "--norc");
		const pane = (index) => tmux("capture-pane", "-p", "-J", "-S", "-150", "-t", `logger:0.${index}`);
		const send = (index, command) => tmux("send-keys", "-t", `logger:0.${index}`, command, "Enter");
		await send(1, "npm run trace:live");
		await wait(() => pane(1), /TRACE_OK_3/);
		const dev =
			"npm run dev:trace -- --offline --no-approve --no-extensions --extension packages/coding-agent/examples/extensions/prompt-probe.ts --model fixture/local --tools read,bash";
		await send(0, dev);
		await wait(() => pane(0), /Ready|Instruções|tokens|instruções:/);
		await send(0, "Faça a verificação.");
		await wait(() => pane(0), /TRACE_OK_5/);
		const live = await wait(() => pane(1), /◂ texto: TRACE_OK_5/);
		assert.match(live, /extensão · systemPrompt: .*prompt-probe.ts/);
		assert.match(live, /CIEL_EXT_OK/);
		assert.match(live, /Faça a verificação\./);
		t.diagnostic(
			live
				.split("\n")
				.filter((line) => /prompt-probe|Faça a verificação|CIEL_EXT_OK|TRACE_OK_5/.test(line))
				.join("\n"),
		);
		await send(0, "/quit");
		await delay(1000);
		await send(0, `${dev} --continue`);
		await delay(3500);
		await send(0, "SECOND_INPUT");
		await wait(() => pane(0), /TRACE_OK_6/);
		await wait(() => pane(1), /◂ texto: TRACE_OK_6/);
		assert.ok(requests.at(-1).some((message) => message.role === "assistant" && message.content === "TRACE_OK_5"));
	},
);
