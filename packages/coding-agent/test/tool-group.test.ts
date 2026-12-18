import { homedir } from "node:os";
import { join } from "node:path";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { withBuiltInRenderers } from "../src/core/tools/renderers/index.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { ToolGroupComponent, toolGroupKind } from "../src/modes/interactive/components/tool-group.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
	return { requestRender: () => {} } as unknown as TUI;
}

describe("ToolGroupComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("recognizes consecutive read/list and search calls", () => {
		expect(toolGroupKind("read")).toBe("read");
		expect(toolGroupKind("ls")).toBe("read");
		expect(toolGroupKind("grep")).toBe("search");
		expect(toolGroupKind("find")).toBe("search");
		expect(toolGroupKind("bash")).toBeUndefined();
	});

	it("renders a shared heading and compact nested rows", () => {
		const group = new ToolGroupComponent("read");
		for (const path of ["a.ts", "b.ts"]) {
			const component = new ToolExecutionComponent(
				"read",
				path,
				{ path, i: "Inspecionar arquivo", offset: 1, limit: 2 },
				{},
				withBuiltInRenderers("read", undefined),
				createFakeTui(),
				".",
			);
			component.setGrouped();
			component.updateResult({
				content: [{ type: "text", text: "one\ntwo" }],
				isError: false,
				durationMs: 1500,
			});
			group.addTool(component);
		}
		for (const width of [55, 80, 120]) {
			group.setExpanded(false);
			const lines = group.render(width);
			// Top border with the heading, one row per call inside the rails, bottom border.
			expect(lines).toHaveLength(4);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			const text = lines.map((line) => stripAnsi(line)).join("\n");
			expect(stripAnsi(lines[0] ?? "")).toMatch(/^ ┌ Read \(2\) · 3\.0s /);
			expect(stripAnsi(lines[3] ?? "")).toMatch(/^ └─+┘ $/);
			expect(text).toMatch(/^ │ ├─ ✓ read a\.ts:1-2 +2 lines │ $/m);
			expect(text).toMatch(/^ │ └─ ✓ read b\.ts:1-2 +2 lines │ $/m);
			expect(text).not.toContain("Inspecionar arquivo");
			expect(text).not.toContain("── OK");
			expect(text).not.toContain("one");
			expect(
				group.handleMouse({
					type: "click",
					button: "left",
					x: 7,
					y: 2,
					screenX: 7,
					screenY: 2,
					width,
					height: lines.length,
					shift: false,
					alt: false,
					ctrl: false,
					clickCount: 1,
				})?.handled,
			).toBe(true);
			const individual = stripAnsi(group.render(width).join("\n"));
			expect(individual).toMatch(/^ │ ├─ ✓ read a\.ts/m);
			expect(individual).toContain("one");
			group.setExpanded(true);
			const expanded = stripAnsi(group.render(width).join("\n"));
			expect(expanded).toContain("Inspecionar arquivo");
			expect(expanded).toMatch(/^ │ │ .*one/m);
			expect(expanded).toMatch(/^ │ {4}.*one/m);
		}
	});

	it("aligns the verb column and the right edge with the heading, and shows the hint once", () => {
		const group = new ToolGroupComponent("read");
		const cwd = process.cwd();
		const calls = [
			["ls", { path: join(cwd, "src"), limit: 100 }, "a"],
			["read", { path: join(cwd, "src", "a.ts") }, "one\ntwo\nthree"],
			["ls", { path: join(homedir(), ".config-elsewhere") }, "a\nb"],
		] as const;
		for (const [name, args, text] of calls) {
			const component = new ToolExecutionComponent(
				name,
				`${name}-${text}`,
				args,
				{},
				withBuiltInRenderers(name, undefined),
				createFakeTui(),
				cwd,
			);
			component.setGrouped();
			component.updateResult({ content: [{ type: "text", text }], isError: false, durationMs: 5 });
			group.addTool(component);
		}
		for (const width of [55, 80, 120]) {
			const lines = group.render(width).map((line) => stripAnsi(line));
			expect(lines).toHaveLength(5);
			// The box keeps the message margin on both sides, and every summary ends at the right rail.
			for (const line of lines) expect(visibleWidth(line)).toBe(width);
			expect(lines[0]).toMatch(/^ ┌ Read \(3\).* to expand ┐ $/);
			// One space after the connector, then a four-cell verb column, then the target relative to cwd.
			expect(lines[1]).toMatch(/^ │ ├─ ✓ ls {3}src {2,}1 item │ $/);
			expect(lines[2]).toMatch(/^ │ ├─ ✓ read src\/a\.ts {2,}3 lines │ $/);
			expect(lines[3]).toMatch(/^ │ └─ ✓ ls {3}~\/\.config-elsewhere {2,}2 items │ $/);
			expect(lines[1]).not.toContain("limit");
		}
		group.setHint(false);
		expect(stripAnsi(group.render(80)[0] ?? "")).not.toContain("to expand");
		expect(group.render(80)).toHaveLength(5);
	});

	it.each(["grep", "find", "ls"])("collapses %s and restores results and warnings on expansion", (name) => {
		const group = new ToolGroupComponent(toolGroupKind(name)!);
		const tool = new ToolExecutionComponent(
			name,
			name,
			{ pattern: "abc", path: "src" },
			{},
			withBuiltInRenderers(name, undefined),
			createFakeTui(),
			".",
		);
		tool.setGrouped();
		group.addTool(tool);
		const content = [{ type: "text" as const, text: "first.ts\nsecond.ts" }];
		tool.updateResult({ content, isError: false });
		for (const width of [55, 80, 120]) {
			const lines = group.render(width);
			expect(lines).toHaveLength(3);
			expect(stripAnsi(lines[1])).toContain(name === "grep" ? "2 lines" : "2 items");
			expect(visibleWidth(lines[1])).toBeLessThanOrEqual(width);
		}
		tool.updateResult({
			content,
			isError: false,
			details: { matchLimitReached: 2, entryLimitReached: 2, resultLimitReached: 2 },
		});
		expect(stripAnsi(group.render(55).join("\n"))).toContain("partial result");
		group.setExpanded(true);
		const expanded = stripAnsi(group.render(55).join("\n"));
		expect(expanded).toContain("second.ts");
		expect(expanded).toContain("Truncated:");
	});

	it("supports removing a failed tool and restoring its standalone framing", () => {
		const group = new ToolGroupComponent("read");
		const ok = new ToolExecutionComponent(
			"read",
			"ok",
			{ path: "a.ts" },
			{},
			withBuiltInRenderers("read", undefined),
			createFakeTui(),
			".",
		);
		const failed = new ToolExecutionComponent(
			"read",
			"err",
			{ path: "missing.ts" },
			{},
			withBuiltInRenderers("read", undefined),
			createFakeTui(),
			".",
		);
		ok.setGrouped();
		failed.setGrouped();
		ok.updateResult({ content: [{ type: "text", text: "ok" }], isError: false, durationMs: 100 });
		failed.updateResult({ content: [{ type: "text", text: "ENOENT" }], isError: true, durationMs: 50 });
		group.addTool(ok);
		group.addTool(failed);

		group.removeTool(failed);
		failed.setGrouped(false);

		expect(stripAnsi(group.render(80)[0] ?? "")).toContain("Read (1)");
		const standaloneLines = failed.render(80).map((line) => stripAnsi(line));
		expect(standaloneLines[0]).toBe("");
		expect(standaloneLines[1]).toMatch(/^ ┌ × Error 50 ms /);
	});
});
