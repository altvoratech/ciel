// Observe real Bash processes through both session executors and replay their saved results.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { Executor } from "../src/core/execution/executor.ts";
import { createBashToolDefinition } from "../src/core/tools/bash.ts";
import { withBuiltInRenderers } from "../src/core/tools/renderers/index.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe.skipIf(process.platform !== "linux").each(["node", "rust"])("Bash view (%s)", (backend) => {
	let cwd: string;
	let executor: Executor;
	beforeAll(() => initTheme("dark"));
	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "ciel-bash-view-"));
		vi.stubEnv("HOME", cwd);
		vi.stubEnv("TMPDIR", cwd);
		vi.stubEnv("BASH_ENV", undefined);
		vi.stubEnv(ENV_AGENT_DIR, join(cwd, "profile"));
		vi.stubEnv("CIEL_EXECUTOR", backend);
		executor = new Executor();
	});
	afterEach(() => {
		executor.close();
		rmSync(cwd, { recursive: true, force: true });
	});

	it("preserves shell state, reports a failed middle stage and keeps skipped commands out of timing", async () => {
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		const command = [
			"v='a | b'; printf '%s' \"$v\" >> once",
			"false && echo skipped || sleep 0.03",
			'echo "$v" | grep missing | tail -n 2',
			`echo "$?:\${PIPESTATUS[*]}"`,
			"exit 17",
		].join("\n");
		const result = await tool.execute("bash", { command });
		expect(result.structuredContent).toMatchObject({ exit_code: 17, output: "0:0 1 0\n" });
		expect(readFileSync(join(cwd, "once"), "utf8")).toBe("a | b");
		const rows = result.details?.rows;
		expect(rows?.map((r) => r.result)).toMatchObject([
			{ codes: [0] },
			{ codes: [0] },
			{ codes: [1] },
			{ kind: "skipped" },
			{ codes: [0], ms: expect.any(Number) },
			{ codes: [0, 1, 0] },
			{ codes: [0] },
			{ codes: [17] },
		]);
		expect(rows?.[4].result).toEqual(expect.objectContaining({ ms: expect.toSatisfy((ms: number) => ms >= 25) }));
		expect(readdirSync(cwd).filter((name) => name.startsWith("ciel-bash-"))).toEqual([]);

		const component = new ToolExecutionComponent(
			"bash",
			"cmd",
			{ command },
			{},
			withBuiltInRenderers("bash", undefined),
			{ requestRender() {} } as TUI,
			cwd,
		);
		component.updateResult({ ...result, isError: true, durationMs: 100 });
		const display = () => stripAnsi(component.render(120).join("\n"));
		expect(display()).toContain('echo "$v"');
		expect(display()).toContain("grep missing exit 1 → tail -n 2");
		expect(display()).toContain("skipped");
		expect(display()).not.toContain("Original command");
		expect(component.render(38).every((line) => visibleWidth(line) <= 38)).toBe(true);
		component.setExpanded(true);
		expect(display()).toContain("Original command");
		for (const line of command.split("\n")) expect(display()).toContain(line);
	});

	it("does not leak expanded data or break pipefail, redirection or errexit", async () => {
		vi.stubEnv("PRIVATE_VALUE", "not-in-trace");
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		const result = await tool.execute("bash", {
			command: 'set -eo pipefail\nprintf "%s" "$PRIVATE_VALUE" > file\nfalse | true\necho never',
		});
		expect(result.structuredContent).toMatchObject({ exit_code: 1, output: "" });
		expect(JSON.stringify(result.details)).not.toContain("not-in-trace");
		expect(result.details?.rows?.[2].result).toMatchObject({ codes: [1, 0] });
		expect(result.details?.rows?.[3].result).toEqual({ kind: "skipped" });
	});

	it("keeps the configured prefix in the original and times compound commands as blocks", async () => {
		const prefix = "set -u";
		const command = 'for i in a b; do echo "$i"; done\nfalse || echo ok';
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true, prefix).bash));
		const result = await tool.execute("bash", { command });
		expect(result.structuredContent).toMatchObject({ output: "a\nb\nok\n", exit_code: 0 });
		expect(result.details?.rows?.map((row) => row.result)).toMatchObject([
			{ codes: [0] },
			{ codes: [0] },
			{ codes: [1] },
			{ codes: [0] },
		]);
		const component = new ToolExecutionComponent(
			"bash",
			"cmd",
			{ command },
			{},
			withBuiltInRenderers("bash", undefined),
			{ requestRender() {} } as TUI,
			cwd,
		);
		component.updateResult({ ...result, isError: false, durationMs: 100 });
		component.setExpanded(true);
		const expanded = stripAnsi(component.render(120).join("\n"));
		expect(expanded.split("Original command")[1]).toContain(`$ ${prefix}`);
	});

	it("does not alter the last argument or assign a later failure to a loop on the same line", async () => {
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		const previous = await tool.execute("bash", { command: 'echo first; echo "$_"' });
		expect(previous.structuredContent).toMatchObject({ output: "first\nfirst\n" });
		const sameLine = await tool.execute("bash", { command: "for i in a b; do echo $i; done; false" });
		expect(sameLine.structuredContent).toMatchObject({ output: "a\nb\n", exit_code: 1 });
		expect(sameLine.details?.rows).toBeUndefined();
	});

	it("respects existing shell startup and cleanly falls back without the viewer", async () => {
		writeFileSync(join(cwd, "startup"), "echo startup");
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		vi.stubEnv("BASH_ENV", join(cwd, "startup"));
		const result = await tool.execute("bash", { command: "echo first; echo second" });
		expect(result.structuredContent).toMatchObject({ output: "startup\nfirst\nsecond\n" });
		vi.stubEnv("BASH_ENV", undefined);
		vi.stubEnv("CIEL_PACKAGE_DIR", join(cwd, "missing/packages/coding-agent"));
		const fallback = await tool.execute("bash", { command: "echo once >> log; cat log" });
		expect(fallback.structuredContent).toMatchObject({ output: "once\n" });
		expect(fallback.details?.rows).toBeUndefined();
	});

	it("cleans up a cancelled trace, preserves partial output and can run another call", async () => {
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		const stop = new AbortController();
		const running = tool.execute(
			"cancel",
			{ command: "printf partial; sleep 10", timeout: 3 },
			stop.signal,
			(update) => {
				if (update.content.length) stop.abort();
			},
		);
		await expect(running).rejects.toThrow(/partial.*Command aborted/s);
		expect(readdirSync(cwd).filter((name) => name.startsWith("ciel-bash-"))).toEqual([]);
		const next = await tool.execute("next", { command: "echo recovered" });
		expect(next.structuredContent).toMatchObject({ output: "recovered\n", exit_code: 0 });
		expect(next.details?.rows).toMatchObject([{ commands: ["echo recovered"], result: { codes: [0] } }]);
	});

	it("discards an incomplete trace instead of replaying the script or inventing results", async () => {
		const tool = wrapToolDefinition(createBashToolDefinition(cwd, executor.tools(true).bash));
		const result = await tool.execute("limit", {
			command: "set -e; echo once >> log\nfor i in {1..600}; do :; done\necho finished",
		});
		expect(result.structuredContent).toMatchObject({ output: "finished\n", exit_code: 0 });
		expect(result.details?.rows).toBeUndefined();
		expect(readFileSync(join(cwd, "log"), "utf8")).toBe("once\n");
	});
});
