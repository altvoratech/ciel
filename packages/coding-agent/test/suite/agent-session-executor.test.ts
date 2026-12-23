// Differential tests exercise the actual bridge and daemon under temporary profiles.
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { Executor, executorSelection } from "../../src/core/execution/executor.ts";
import { ExecutorConnection } from "../../src/core/execution/executor-connection.ts";
import { convertToLlm } from "../../src/core/session/messages.ts";
import { createAllTools } from "../../src/core/tools/index.ts";
import * as shell from "../../src/utils/shell.ts";
import { createHarness, createTestUiContext, getToolResult, type Harness } from "./harness.ts";

describe("Ciel native executor", () => {
	let harness: Harness;
	let executor: Executor;
	let cwd: string;
	beforeEach(async () => {
		vi.stubEnv("CIEL_EXECUTOR", "rust");
		vi.stubEnv("CIEL_OFFLINE", "1");
		harness = await createHarness({ initialActiveToolNames: ["read", "write", "edit", "bash", "secure_sudo"] });
		cwd = harness.tempDir;
		vi.stubEnv(ENV_AGENT_DIR, join(cwd, ".profile"));
		vi.stubEnv("HOME", cwd);
		harness.settingsManager.setProjectTrusted(true);
		executor = new Executor();
	});
	afterEach(() => {
		executor.close();
		harness.cleanup();
	});

	it("preserves BOM, mixed newlines, diffs, concurrent edit order and multi-frame writes", async () => {
		const local = createAllTools(cwd);
		const native = createAllTools(cwd, executor.tools(true));
		const path = "src/file";
		const content = "\uFEFFfirst\r\nmiddle\nlast\r\n";
		const edit = { path, edits: [{ oldText: "middle", newText: "after" }] };
		const original = await local.write.execute("w", { path, content });
		const expected = await local.edit.execute("e", edit);
		const bytes = readFileSync(join(cwd, path));
		expect(await native.write.execute("w", { path, content })).toEqual(original);
		expect(await native.edit.execute("e", edit)).toEqual(expected);
		expect(readFileSync(join(cwd, path))).toEqual(bytes);
		const large = "é".repeat(300000);
		await Promise.all([
			native.write.execute("1", { path, content: `${large} abc` }),
			native.edit.execute("2", { path, edits: [{ oldText: "abc", newText: "def" }] }),
			native.edit.execute("3", { path, edits: [{ oldText: "def", newText: "ghi" }] }),
		]);
		expect(readFileSync(join(cwd, path), "utf8")).toBe(`${large} ghi`);
		await expect(native.edit.execute("4", edit)).rejects.toThrow();
		expect(readFileSync(join(cwd, path), "utf8")).toBe(`${large} ghi`);
	});

	it("refuses to replace a symbolic link or a file with other hard links, and keeps the target", async () => {
		const target = join(cwd, "secret");
		writeFileSync(target, "keep");
		symlinkSync(target, join(cwd, "link"));
		linkSync(target, join(cwd, "hard"));
		await expect(executor.writeBytes(join(cwd, "link"), Buffer.from("evil"), 0o644)).rejects.toThrow();
		await expect(executor.writeBytes(join(cwd, "hard"), Buffer.from("evil"), 0o644)).rejects.toThrow();
		expect(readFileSync(target, "utf8")).toBe("keep");
		await executor.writeBytes(join(cwd, "fresh", "file"), Buffer.from("new"), 0o600);
		expect(readFileSync(join(cwd, "fresh", "file"), "utf8")).toBe("new");
	});

	it("matches directory, fd and rg results, context, limits and errors", async () => {
		const local = createAllTools(cwd);
		const native = createAllTools(cwd, executor.tools(true));
		mkdirSync(join(cwd, "src"));
		writeFileSync(join(cwd, "src/a.txt"), "before\nhere\nafter\nhere\n");
		writeFileSync(join(cwd, ".hidden"), "");
		if (process.platform !== "win32") symlinkSync("src", join(cwd, "alias"));
		for (const [name, args] of [
			["ls", {}],
			["ls", { limit: 1 }],
			["find", { pattern: "src/*.txt" }],
			["find", { pattern: "*.missing" }],
			["grep", { pattern: "here", glob: "src/*.txt", context: 1, limit: 1 }],
			["grep", { pattern: "missing" }],
			["grep", { pattern: "here", path: "src/a.txt" }],
		] as const) {
			const expected = await local[name].execute(name, args);
			expect(await native[name].execute(name, args)).toEqual(expected);
		}
		for (const name of ["find", "ls", "grep"] as const) {
			const args = { path: "missing", pattern: "." };
			const expected = await local[name].execute(name, args).catch((e: Error) => e);
			if (!(expected instanceof Error)) throw new Error("Expected missing path failure");
			await expect(native[name].execute(name, args)).rejects.toThrow(expected.message);
		}
		await expect(native.grep.execute("invalid", { pattern: "[" })).rejects.toThrow(/regex/);
	});

	it.skipIf(process.platform === "win32")(
		"never retries an unacknowledged write and reconnects for a new operation",
		async () => {
			const bin = join(cwd, "bin");
			mkdirSync(bin);
			writeFileSync(
				join(bin, "ciel-executor"),
				`#!/usr/bin/env node
const fs = require("node:fs");
process.stdin.once("data", (chunk) => {
  fs.appendFileSync(process.env.HOME + "/effect", chunk.subarray(13 + chunk.readUInt32BE(9)));
  process.exit(1);
});
`,
				{ mode: 0o700 },
			);
			vi.stubEnv("CIEL_PACKAGE_DIR", join(cwd, "packages/coding-agent"));
			const ops = executor.tools(true).write!.operations!;
			const path = join(cwd, "effect");
			await expect(ops.writeFile(path, "once")).rejects.toThrow(/outcome unknown/);
			expect(readFileSync(path, "utf8")).toBe("once");
			vi.stubEnv("CIEL_PACKAGE_DIR", undefined);
			await ops.writeFile(join(cwd, "new"), "after");
			expect(readFileSync(join(cwd, "new"), "utf8")).toBe("after");
			expect(readFileSync(path, "utf8")).toBe("once");
		},
	);

	it.skipIf(process.platform === "win32")(
		"distinguishes a missing binary, a stalled bridge and a startup failure from a lost operation",
		async () => {
			const bin = join(cwd, "bin");
			const program = join(bin, "ciel-executor");
			vi.stubEnv("CIEL_PACKAGE_DIR", join(cwd, "packages/coding-agent"));
			const missing = new ExecutorConnection();
			await expect(missing.request({ op: "lstat", path: cwd })).rejects.toThrow(
				/^Cannot start ciel-executor \(ENOENT\)\. Run npm run build:native\.$/,
			);
			mkdirSync(bin);
			writeFileSync(program, "#!/usr/bin/env node\nprocess.stdin.resume();\n", { mode: 0o700 });
			const stalled = new ExecutorConnection();
			try {
				await expect(stalled.request({ op: "lstat", path: cwd }, { timeoutMs: 20 })).rejects.toThrow(
					/ciel-executor did not answer lstat in time/,
				);
			} finally {
				stalled.close();
			}
			writeFileSync(program, "#!/usr/bin/env node\nconsole.error('index too large');\nprocess.exit(1);\n", {
				mode: 0o700,
			});
			await expect(new ExecutorConnection().request({ op: "lstat", path: cwd })).rejects.toThrow(
				/outcome unknown.*\nciel-executor: index too large$/s,
			);
		},
	);

	it("rejects misspelled executor selections instead of keeping Node silently", () => {
		expect([...executorSelection(" read , ls ")]).toEqual(["read", "ls"]);
		expect(executorSelection("").size).toBe(0);
		expect(executorSelection("node").has("read")).toBe(false);
		expect(() => executorSelection("read,raed")).toThrow("Unknown CIEL_EXECUTOR value: raed");
	});

	it("never sends stale reads or closes to the next daemon generation", async () => {
		const requests = vi.spyOn(ExecutorConnection.prototype, "request");
		const stream = executor.tools(true).read!.operations!.createReadStream!;
		const path = join(cwd, "chunks");
		writeFileSync(path, "x".repeat(800000));
		const old = stream(path, {})[Symbol.asyncIterator]();
		expect((await old.next()).done).toBe(false);
		const first = requests.mock.contexts[0];
		if (!(first instanceof ExecutorConnection)) throw new Error("No executor connection captured");
		first.close();
		const current = stream(path, {})[Symbol.asyncIterator]();
		try {
			expect((await current.next()).done).toBe(false);
			await expect(old.next()).rejects.toThrow("outcome unknown");
			expect((await current.next()).done).toBe(false);
		} finally {
			await current.return?.();
		}
	});

	it("keeps PowerShell platform availability and command results", async () => {
		const local = createAllTools(cwd).powershell;
		const native = createAllTools(cwd, executor.tools(true)).powershell;
		const args = { command: "Write-Output 'ciel'" };
		if (process.platform === "win32") {
			expect((await native.execute("pwsh", args)).content).toEqual((await local.execute("pwsh", args)).content);
		} else {
			await expect(native.execute("pwsh", args)).rejects.toThrow("only available on Windows");
		}
	});

	it.skipIf(process.platform === "win32")(
		"passes PowerShell argv, Unicode and environment through both process backends",
		async () => {
			const program = join(cwd, "powershell.exe");
			writeFileSync(
				program,
				`#!/usr/bin/env node
console.log(process.env.POWERSHELL_TELEMETRY_OPTOUT, ...process.argv.slice(2));
process.exitCode = 7;
`,
				{ mode: 0o700 },
			);
			vi.spyOn(shell, "getPowerShellConfig").mockReturnValue({ shell: program, args: [...shell.POWERSHELL_ARGS] });
			vi.stubEnv("POWERSHELL_TELEMETRY_OPTOUT", undefined);
			const args = { command: "Write-Output 'olá; $env:PATH'" };
			const local = await createAllTools(cwd).powershell.execute("ps", args);
			const native = await createAllTools(cwd, executor.tools(true)).powershell.execute("ps", args);
			expect(native.content).toEqual(local.content);
			expect(native.content).toMatchObject([
				{ text: expect.stringMatching(/^1 -NoProfile.*olá; \$env:PATH.*exit 1.*code 7/s) },
			]);
		},
	);

	it("matches Bash status and error output with an explicit timeout and per-tool selection", async () => {
		vi.stubEnv("CIEL_EXECUTOR", "bash,write");
		vi.stubEnv("CIEL_BASH_TIMEOUT_SECONDS", "0.001");
		const selected = new Executor();
		try {
			const opts = selected.tools(true);
			expect(opts.read?.operations).toBeUndefined();
			expect(opts.write?.operations).toBeDefined();
			const args = { command: "sleep 0.05; printf 'falha' >&2; exit 17", timeout: 3 };
			const local = await createAllTools(cwd).bash.execute("bash", args);
			const native = await createAllTools(cwd, opts).bash.execute("bash", args);
			expect(native.content).toEqual(local.content);
			expect(native.isError).toBe(true);
			expect(native.structuredContent).toMatchObject({ exit_code: 17, output: "falha" });
		} finally {
			selected.close();
		}
	});

	it("streams partial output, times out, cancels and reuses the daemon", async () => {
		const { session } = harness;
		vi.stubEnv("CIEL_BASH_TIMEOUT_SECONDS", "0.3");
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf partial; sleep 20" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("go");
		expect(getToolResult(harness, "bash").content).toMatchObject([
			{ text: expect.stringMatching(/partial.*timed out after 0.3/s) },
		]);
		const seen = Promise.withResolvers<void>();
		const running = session.executeBash("printf alive; sleep 20", () => seen.resolve());
		await seen.promise;
		session.abortBash();
		expect(await running).toMatchObject({ cancelled: true, output: "alive" });
		expect(await session.executeBash("printf recovered")).toMatchObject({ exitCode: 0, output: "recovered" });
	});

	it.skipIf(process.platform === "win32")("reaps background descendants and isolates concurrent streams", async () => {
		const shell = executor.bash();
		const outputs = await Promise.all(
			["one", "two", "three"].map(async (tag) => {
				let text = "";
				await shell.exec(`printf '${tag}:%s' "$PPID"`, cwd, {
					onData: (chunk) => {
						text += chunk;
					},
				});
				return text.split(":");
			}),
		);
		expect(outputs.map(([tag]) => tag)).toEqual(["one", "two", "three"]);
		expect(new Set(outputs.map(([, pid]) => pid)).size).toBe(1);
		const result = await harness.session.executeBash("(sleep 0.2; printf orphan > orphan) &");
		expect(result.exitCode).toBe(0);
		await harness.session.executeBash("sleep 0.4");
		expect(existsSync(join(cwd, "orphan"))).toBe(false);
	});

	it("reports local changes without a turn and compares only checkpoints of this branch", async () => {
		const git = (...args: string[]) =>
			execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@invalid", ...args], { cwd });
		git("init", "-q");
		git("commit", "-qm", "base", "--allow-empty");
		const reports: string[] = [];
		harness.session.subscribe((e) => {
			if (e.type === "message_end" && e.message.role === "custom" && e.message.customType === "ciel-mudancas")
				reports.push(String(e.message.content));
		});
		const report = () => harness.session.prompt("/ciel mudancas");
		await report();
		writeFileSync(join(cwd, "example"), "a");
		git("add", "example");
		git("commit", "-qm", "feature");
		writeFileSync(join(cwd, "example"), "b");
		await report();
		expect(reports[0]).toContain("Sem checkpoint");
		expect(reports[1]).toMatch(/Commits desde o checkpoint:.*feature.*Fora do índice \(1\): "example"/s);
		expect(convertToLlm(harness.session.messages).at(-1)?.content).toMatchObject([
			{ text: expect.stringMatching(/Commits since checkpoint:.*feature.*Unstaged \(1\): "example"/s) },
		]);
		git("branch", "other");
		git("switch", "-q", "other");
		await report();
		expect(reports[2]).toContain("Sem checkpoint");
		git("switch", "-q", "-");
		git("config", "filter.demo.clean", "false");
		await report();
		expect(reports[3]).toContain("HEAD não mudou");
		expect(reports[3]).toContain("filtros Git externos");
		harness.settingsManager.setProjectTrusted(false);
		await expect(report()).rejects.toThrow("projeto confiável");
	});

	it("cancels inventory without saving a checkpoint or publishing a late report", async () => {
		const started = Promise.withResolvers<void>();
		vi.spyOn(Executor.prototype, "run").mockImplementationOnce(async (_argv, _cwd, _env, _output, signal) => {
			started.resolve();
			await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
			return 0;
		});
		const report = harness.session.prompt("/ciel mudancas");
		await started.promise;
		await harness.session.abort();
		await report;
		expect(harness.session.sessionManager.getBranch().filter((e) => e.type === "custom")).toEqual([]);
		expect(harness.session.state.messages).toHaveLength(0);
	});

	it("stops a Git report that exceeds its byte budget and does not advance the checkpoint", async () => {
		const run = vi.spyOn(Executor.prototype, "run").mockImplementationOnce(async (_argv, _cwd, _env, output) => {
			output(Buffer.alloc(128 * 1024), "stderr");
			output(Buffer.from("\n"), "stdout");
			return 0;
		});
		await harness.session.prompt("/ciel mudancas");
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0][4]?.aborted).toBe(true);
		expect(harness.session.state.messages.at(-1)).toMatchObject({
			role: "custom",
			content: expect.stringContaining("incompleto"),
		});
		expect(
			harness.session.sessionManager
				.getBranch()
				.some((e) => e.type === "custom" && e.customType === "ciel-git-checkpoint"),
		).toBe(false);
	});

	it.skipIf(process.platform !== "linux")(
		"requires local approval and delegates authentication without credentials in argv or environment",
		async () => {
			vi.stubEnv("SUDO_ASKPASS", "/usr/bin/true");
			vi.stubEnv("API_KEY", "never-forward");
			const run = vi.spyOn(Executor.prototype, "run").mockResolvedValue(0);
			const select = vi.fn().mockResolvedValueOnce("refuse").mockResolvedValue("approve");
			const call = async (arg: string) => {
				harness.setResponses([
					fauxAssistantMessage([fauxToolCall("secure_sudo", { executable: "/usr/bin/id", args: [arg] })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("done"),
				]);
				await harness.session.prompt("go");
			};
			await harness.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select }) });
			await call("-u");
			expect(select).not.toHaveBeenCalled();
			await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
			await call("hidden\u202e");
			vi.stubEnv("SUDO_ASKPASS", undefined);
			await call("-u");
			vi.stubEnv("SUDO_ASKPASS", "/usr/bin/true");
			expect(select).not.toHaveBeenCalled();
			expect(run).not.toHaveBeenCalled();
			await call("-u");
			await call("-u");
			expect(select).toHaveBeenCalledTimes(1);
			expect(run).not.toHaveBeenCalled();
			await call("-g");
			expect(run).toHaveBeenCalledTimes(1);
			const [argv, dir, env] = run.mock.calls[0];
			expect(argv).toEqual(["/usr/bin/sudo", "-k", "-A", "--", realpathSync("/usr/bin/id"), "-g"]);
			expect(dir).toBe(cwd);
			expect(env.SUDO_ASKPASS).toBe(realpathSync("/usr/bin/true"));
			expect(env.API_KEY).toBeUndefined();
			expect(select.mock.calls[1][0]).toContain("-g");
		},
	);
});
