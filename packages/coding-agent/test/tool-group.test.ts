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
			expect(lines).toHaveLength(3);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			const text = lines.map((line) => stripAnsi(line)).join("\n");
			expect(stripAnsi(lines[0] ?? "")).toContain("Leitura (2)");
			expect(text).toMatch(/^├─ +✓ a\.ts:1-2 +2 linhas *$/m);
			expect(text).toMatch(/^└─ +✓ b\.ts:1-2 +2 linhas *$/m);
			expect(text).not.toContain("Inspecionar arquivo");
			expect(text).not.toContain("── OK");
			expect(text).not.toContain("one");
			group.setExpanded(true);
			const expanded = stripAnsi(group.render(width).join("\n"));
			expect(expanded).toContain("Inspecionar arquivo");
			expect(expanded).toMatch(/^│ .*one/m);
			expect(expanded).toMatch(/^ {3}.*one/m);
		}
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

		expect(stripAnsi(group.render(80)[0] ?? "")).toContain("Leitura (1)");
		const standaloneLines = failed.render(80).map((line) => stripAnsi(line));
		expect(standaloneLines[0]).toBe("");
		expect(standaloneLines.join("\n")).toContain("── Erro");
	});
});
