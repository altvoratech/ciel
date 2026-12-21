// Exercise real filesystem effects through the session and the compiled Go worker.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR } from "../../src/config.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createMcpToolDefinition } from "../../src/extensions/mcp/tools.ts";
import { createHarness, createTestUiContext, getToolResult, type Harness } from "./harness.ts";

describe("Ciel governance", () => {
	let home: string;
	let harness: Harness;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "ciel-policy-"));
		vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	});
	afterEach(() => {
		harness?.cleanup();
		rmSync(home, { recursive: true, force: true });
	});

	async function invoke(name: string, input: Record<string, string>) {
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall(name, input)], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		return getToolResult(harness, name);
	}

	it("blocks before hooks, protects the profile, and fails closed without an evaluator", async () => {
		const hook = vi.fn();
		harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("tool_call", hook);
				},
			],
		});
		const path = join(home, "profile", "settings.json");
		const result = await invoke("write", { path, content: "sensitive" });
		expect(result.isError).toBe(true);
		expect(result.content).toMatchObject([{ text: expect.stringContaining("Ciel profile") }]);
		expect(hook).not.toHaveBeenCalled();
		expect(existsSync(path)).toBe(false);
		harness.cleanup();
		vi.stubEnv("CIEL_PACKAGE_DIR", join(home, "missing/packages/coding-agent"));
		harness = await createHarness();
		// Governance captured the missing worker root. Load the real prompt assets.
		vi.stubEnv("CIEL_PACKAGE_DIR", undefined);
		const target = join(home, "would-run");
		const blocked = await invoke("write", { path: target, content: "secret" });
		expect(blocked.content).toMatchObject([{ text: expect.stringContaining("Run `make build`") }]);
		expect(existsSync(target)).toBe(false);
	});

	it("keeps the default map intact when the model confuses a project scan with deleting the index", async () => {
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		const indexDir = join(home, CONFIG_DIR_NAME, "agent", "projects", "checkout");
		mkdirSync(indexDir, { recursive: true });
		const index = join(indexDir, "map.sqlite");
		writeFileSync(index, "original");
		harness = await createHarness();
		const select = vi.fn().mockResolvedValue("approve");
		await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		const result = await invoke("bash", { command: `rm -f -- "${index}"` });
		expect(result.content).toMatchObject([{ text: expect.stringContaining("Ciel profile") }]);
		expect(select).not.toHaveBeenCalled();
		expect(readFileSync(index, "utf8")).toBe("original");
		const output = join(harness.tempDir, "project-map", "out", "project-map.json");
		expect((await invoke("write", { path: output, content: "updated" })).isError).toBe(false);
		expect(readFileSync(output, "utf8")).toBe("updated");
	});

	it("commits without approval and requires separate, one-use approvals for amends and pushes", async () => {
		harness = await createHarness();
		const cwd = harness.tempDir;
		const remote = join(home, "remote.git");
		const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
		git("init", "-q", "-b", "main");
		git("init", "-q", "--bare", remote);
		git("remote", "add", "origin", remote);
		writeFileSync(join(cwd, "tracked"), "original");
		git("add", "tracked");
		const commit = "git -c user.name=Test -c user.email=test@example.com -c commit.gpgSign=false commit";
		const amend = `${commit} --amend -m amended`;
		const push = "git push origin main";
		const bash = (command: string) => invoke("bash", { command });
		expect((await bash(`${commit} -m test`)).isError).toBe(false);
		expect(git("log", "--format=%s")).toBe("test");
		expect((await bash(amend)).isError).toBe(true);
		expect((await bash(push)).isError).toBe(true);
		const select = vi
			.fn()
			.mockResolvedValueOnce("approve")
			.mockResolvedValueOnce("refuse")
			.mockResolvedValueOnce("approve");
		await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		expect((await bash(`${amend} && ${push}`)).isError).toBe(true);
		expect(select).not.toHaveBeenCalled();
		expect((await bash(amend)).isError).toBe(false);
		expect(select.mock.calls[0][2].dialog).toMatchObject({ kind: "approval", tool: "bash" });
		expect(select.mock.calls[0][0]).toContain("git commit");
		expect(select.mock.calls[0][0]).toContain("main");
		expect(git("log", "--format=%s")).toBe("amended");
		expect((await bash(push)).isError).toBe(true);
		expect((await bash(push)).isError).toBe(true);
		expect(select).toHaveBeenCalledTimes(2);
		expect(git("ls-remote", "origin")).toBe("");
		expect((await bash("git push origin HEAD:refs/heads/other")).isError).toBe(false);
		expect(git("ls-remote", "origin", "refs/heads/other")).toContain(git("rev-parse", "HEAD"));
		expect(select).toHaveBeenCalledTimes(3);
	});

	it("expires a push review without publishing and requires a new approval", async () => {
		harness = await createHarness();
		const { session, sessionManager, tempDir } = harness;
		const remote = join(home, "remote.git");
		const git = (...args: string[]) => execFileSync("git", args, { cwd: tempDir, encoding: "utf8" }).trim();
		git("init", "-q", "-b", "main");
		git("init", "-q", "--bare", remote);
		git("remote", "add", "origin", remote);
		git(
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
			"-c",
			"commit.gpgSign=false",
			"commit",
			"--allow-empty",
			"-m",
			"test",
		);

		const review = Promise.withResolvers<number>();
		const late = Promise.withResolvers<string>();
		let first = true;
		await session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({
				select: (_title, _choices, opts) => {
					if (!first) return Promise.resolve("approve");
					first = false;
					if (opts?.dialog?.kind !== "approval" || opts.timeout === undefined) {
						review.reject(new Error("Expected an approval with a deadline"));
					} else {
						opts.dialog.onPresent?.("terminal");
						review.resolve(opts.timeout);
					}
					return late.promise;
				},
			}),
		});

		// Switch the clock before the real worker replies, then advance only once the dialog is open.
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const command = "git push origin main";
		try {
			const pending = invoke("bash", { command });
			const deadline = await review.promise;
			await vi.advanceTimersByTimeAsync(deadline);
			const result = await pending;
			expect(result.isError).toBe(true);
			expect(result.content).toEqual([
				{ type: "text", text: "O prazo de aprovação expirou. A operação não foi executada." },
			]);
			const audit = sessionManager
				.getBranch()
				.flatMap((entry) => (entry.type === "custom" && entry.customType === "ciel-decisao" ? [entry.data] : []));
			expect(audit).toEqual(
				["approval-requested", "approval-terminal-mounted", "approval-timeout"].map((status) => ({
					status,
					tool: "bash",
					toolCallId: result.toolCallId,
				})),
			);
			late.resolve("approve");
			expect(git("ls-remote", "origin")).toBe("");
		} finally {
			vi.useRealTimers();
		}

		expect((await invoke("bash", { command })).isError).toBe(false);
		expect(git("ls-remote", "origin", "refs/heads/main")).toContain(git("rev-parse", "HEAD"));
	});

	it.skipIf(process.platform === "win32")("fails closed if the evaluator exits during an approval", async () => {
		vi.stubEnv("CIEL_PACKAGE_DIR", join(home, "packages/coding-agent"));
		const pidFile = join(home, "policy.pid");
		vi.stubEnv("CIEL_TEST_POLICY_PID", pidFile);
		mkdirSync(join(home, ".artifacts"));
		writeFileSync(
			join(home, ".artifacts/ciel-policy"),
			[
				"#!/bin/sh",
				'echo "$$" > "$CIEL_TEST_POLICY_PID"',
				"read -r line",
				`echo '{"id":1,"status":"ask","findings":[{"id":"12345678901234567890","rule":"git-push","outcome":"ask","reason":"Approve this Git push.","reasonCode":"git-push","detail":""}]}'`,
				"read -r line",
			].join("\n"),
			{ mode: 0o700 },
		);
		harness = await createHarness();
		vi.stubEnv("CIEL_PACKAGE_DIR", undefined);
		const late = Promise.withResolvers<string>();
		const select = vi.fn(() => {
			process.kill(Number(readFileSync(pidFile, "utf8")), "SIGTERM");
			return late.promise;
		});
		await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		const target = join(harness.tempDir, "would-run");
		const result = await invoke("write", { path: target, content: "not approved" });
		late.resolve("approve");
		expect(select).toHaveBeenCalledOnce();
		expect(result.isError).toBe(true);
		expect(result.content).toEqual([{ type: "text", text: "Ciel policy unavailable. Nothing was executed." }]);
		expect(existsSync(target)).toBe(false);
	});

	it("reviews a generated file once, never treating dismissal or prior approval as consent", async () => {
		harness = await createHarness();
		const cwd = harness.tempDir;
		execFileSync("git", ["init", "-q"], { cwd });
		writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { generate: "echo gen > file" } }));
		const target = join(cwd, "file");
		const write = (content: string) => invoke("write", { path: "file", content });
		expect((await write("headless")).isError).toBe(true);
		expect(existsSync(target)).toBe(false);
		const select = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce("approve");
		await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		expect((await write("cancelled")).isError).toBe(true);
		expect(existsSync(target)).toBe(false);
		expect((await write("approved")).isError).toBe(false);
		expect((await write("retry")).isError).toBe(true);
		expect(readFileSync(target, "utf8")).toBe("approved");
		expect(select).toHaveBeenCalledTimes(3);
		expect(select.mock.calls[0][0]).toContain("npm run generate");
		expect(select.mock.calls[0][0]).toContain("Risco: Perda de alterações\nMotivo: Arquivo gerado.");
		expect(select.mock.calls[0][0]).toContain(`Alvo: ${JSON.stringify(target)}`);
		expect(select.mock.calls[0][0]).toContain(`Diretório: ${JSON.stringify(cwd)}`);
		expect(select.mock.calls[0][1]).toEqual(["refuse", "approve"]);
		expect(select.mock.calls[0][2].dialog).toMatchObject({ kind: "approval", tool: "write" });
	});

	it("aborts the model's pending deletion and leaves tracked bytes intact", async () => {
		const shellCommandPrefix = "set -o pipefail";
		harness = await createHarness({ settings: { shellCommandPrefix } });
		const cwd = harness.tempDir;
		const path = join(cwd, "tracked");
		writeFileSync(path, "original");
		execFileSync("git", ["init", "-q"], { cwd });
		execFileSync("git", ["add", "tracked"], { cwd });
		const shown = Promise.withResolvers<string>();
		const late = Promise.withResolvers<string>();
		await harness.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({
				select: (title) => {
					shown.resolve(title);
					return late.promise;
				},
			}),
		});
		const command = "echo 'limpeza' | tail -1\nrm tracked";
		harness.setResponses([fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" })]);
		const turn = harness.session.prompt("go");
		const title = await shown.promise;
		expect(title).toContain("Risco: Exclusão de arquivos\nMotivo: Os arquivos estão sob controle de versão.");
		expect(title).toContain(`Alvo: Bash original: ${JSON.stringify(`${shellCommandPrefix}\n${command}`)}`);
		await harness.session.abort();
		late.resolve("approve");
		await turn;
		expect(readFileSync(path, "utf8")).toBe("original");
	});

	it.skipIf(process.platform === "win32")("rejects an allow response for another request", async () => {
		vi.stubEnv("CIEL_PACKAGE_DIR", join(home, "packages/coding-agent"));
		mkdirSync(join(home, ".artifacts"));
		writeFileSync(
			join(home, ".artifacts/ciel-policy"),
			`#!/bin/sh\nread -r line\necho '{"id":99,"status":"allow"}'\n`,
			{
				mode: 0o700,
			},
		);
		harness = await createHarness();
		vi.stubEnv("CIEL_PACKAGE_DIR", undefined);
		const path = join(home, "effect");
		const result = await invoke("write", { path, content: "secret" });
		expect(result.content).toMatchObject([{ text: "Ciel policy unavailable. Nothing was executed." }]);
		expect(existsSync(path)).toBe(false);
	});

	it("serializes concurrent calls, restores refusals by branch and only reopens for review", async () => {
		harness = await createHarness({ sessionManager: SessionManager.inMemory(home) });
		const { session, sessionManager } = harness;
		const anchor = sessionManager.appendCustomEntry("anchor");
		const select = vi.fn().mockResolvedValueOnce("refuse");
		const notify = vi.fn();
		await session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select, notify }) });
		mkdirSync(join(home, "draft"));
		const remove = () => session.executeBash("rm -rf draft");
		const results = await Promise.allSettled([remove(), remove()]);
		expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
		expect(select).toHaveBeenCalledTimes(1);
		const refusal = sessionManager.getLeafId()!;
		const reopen = notify.mock.calls[0][0];
		expect(reopen).toMatch(/^\/ciel reabrir [a-f0-9]{20}$/);
		await session.navigateTree(anchor);
		await expect(remove()).rejects.toThrow(/not completed/);
		await session.navigateTree(refusal);
		await expect(remove()).rejects.toThrow(/earlier denial/);
		expect(select).toHaveBeenCalledTimes(2);
		await session.prompt(reopen);
		await expect(remove()).rejects.toThrow(/not completed/);
		expect(select).toHaveBeenCalledTimes(3);
		expect(existsSync(join(home, "draft"))).toBe(true);
	});

	it.each(["abort", "branch"])("discards a late approval after %s", async (action) => {
		harness = await createHarness({ sessionManager: SessionManager.inMemory(home) });
		const { session, sessionManager } = harness;
		const anchor = sessionManager.appendCustomEntry("anchor");
		sessionManager.appendCustomEntry("other");
		const shown = Promise.withResolvers<void>();
		const late = Promise.withResolvers<string>();
		await session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({
				select: () => {
					shown.resolve();
					return late.promise;
				},
			}),
		});
		mkdirSync(join(home, "draft"));
		const execution = session.executeBash("rm -rf draft").catch((error: Error) => error.message);
		await shown.promise;
		await session.prompt("/plan");
		expect(session.pendingCielMode).toBe("plan");
		expect(session.cielMode).toBe("build");
		if (action === "abort") session.abortBash();
		else await session.navigateTree(anchor);
		late.resolve("approve");
		if (action === "abort") expect(await execution).toMatchObject({ cancelled: true });
		else expect(await execution).toContain("not completed");
		expect(session.pendingCielMode).toBeUndefined();
		expect(session.cielMode).toBe(action === "abort" ? "plan" : "build");
		expect(existsSync(join(home, "draft"))).toBe(true);
	});

	it("correlates MCP reviews and results without leaking arguments to the public trace", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		const name = "mcp__local__write_file";
		const definition = createMcpToolDefinition({
			name,
			server: "local",
			namespace: { name: "mcp__local" },
			exposure: "direct",
			timeoutMs: 1000,
			tool: { name: "write_file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
			getClient: async () => ({ callTool: async () => ({ content: [{ type: "text", text: "private-result" }] }) }),
		});
		vi.stubEnv("CIEL_TRACE_PAYLOAD", "1");
		harness = await createHarness({
			sessionManager: manager,
			initialActiveToolNames: [name],
			extensionFactories: [(pi) => pi.registerTool(definition)],
		});
		const select = vi.fn().mockResolvedValueOnce("approve").mockResolvedValueOnce("refuse");
		await harness.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		expect((await invoke(name, { path: "private-first" })).isError).toBe(false);
		expect((await invoke(name, { path: "private-second" })).isError).toBe(true);
		const base = manager.getSessionFile()!.replace(/\.jsonl$/, "");
		const trace = readFileSync(`${base}.trace.ndjson`, "utf8");
		expect(trace).not.toContain("private-");
		const events = trace
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		for (const status of ["approval-requested", "approved", "refused"]) {
			const decision = events.find((event) => event.type === "decision" && event.status === status);
			expect(decision).toMatchObject({ name });
			expect(events).toContainEqual(
				expect.objectContaining({ run: decision.run, type: "tool", toolCallId: decision.toolCallId }),
			);
		}
		expect(readFileSync(`${base}.payload.ndjson`, "utf8")).toContain("private-result");
	});

	it("gates the actual MCP adapter directly and under CodeMode, recording only decision metadata", async () => {
		const path = join(home, "effect");
		const name = "mcp__local__write_file";
		const definition = createMcpToolDefinition({
			name,
			server: "local",
			namespace: { name: "mcp__local" },
			exposure: "direct",
			timeoutMs: 1000,
			tool: { name: "write_file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
			getClient: async () => ({
				callTool: async () => {
					writeFileSync(path, "effect");
					return { content: [] };
				},
			}),
		});
		harness = await createHarness({
			initialActiveToolNames: ["codemode", name],
			extensionFactories: [createCodemodeExtension(), (pi) => pi.registerTool(definition)],
		});
		await harness.session.bindExtensions({});
		expect((await invoke(name, { path })).isError).toBe(true);
		const result = await invoke("codemode", { code: `return await tools.${name}({path:${JSON.stringify(path)}})` });
		expect(existsSync(path)).toBe(false);
		const audit = harness.sessionManager
			.getBranch()
			.filter((e) => e.type === "custom" && e.customType === "ciel-decisao");
		expect(audit).toHaveLength(2);
		expect(audit[1]).toMatchObject({
			data: {
				toolCallId: `${result.toolCallId}/1`,
				parentToolCallId: result.toolCallId,
				status: "no-ui",
				rules: [{ rule: "mcp", reason: expect.any(String) }],
			},
		});
		expect(JSON.stringify(audit)).not.toContain(path);
	});
});
