// Rows of the shell renderer fit the terminal and keep each row's outcome in view.
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { withBuiltInRenderers } from "../src/core/tools/renderers/index.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { highlightCode, initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("bash rows", () => {
	beforeAll(() => initTheme("dark"));

	it("cuts commands to the width and keeps the exit status and time at the right edge", () => {
		const long = `rg -n '${"x".repeat(150)}' packages/*/package.json`;
		const command = `${long}; echo "exit:$?" | head -3`;
		const component = new ToolExecutionComponent(
			"bash",
			"call",
			{ command, i: "Buscar libs" },
			{},
			withBuiltInRenderers("bash", undefined),
			{ requestRender() {} } as TUI,
			"/tmp",
		);
		component.updateResult({
			content: [{ type: "text", text: "exit:1" }],
			details: {
				rows: [
					{ condition: "", commands: [long], result: { kind: "done", codes: [1], ms: 5 } },
					{
						condition: "",
						commands: ['echo "exit:$?"', "head -3"],
						result: { kind: "done", codes: [0, 0], ms: 0 },
					},
				],
			},
			isError: false,
			durationMs: 16,
		});

		for (const width of [40, 60, 100]) {
			const lines = component.render(width).map((line) => stripAnsi(line));
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			const row = lines.find((line) => line.includes("rg -n"))?.trimEnd();
			expect(row).toMatch(/…\s+exit 1 {2}5 ms │$/);
		}

		const wide = component.render(260).map((line) => stripAnsi(line).trimEnd());
		expect(wide.some((line) => line.startsWith(` │ ${long} `) && line.endsWith("exit 1  5 ms │"))).toBe(true);
		expect(wide.some((line) => /^ │ echo "exit:\$\?" ✓ → head -3 +✓ {2}<1 ms │$/.test(line))).toBe(true);
	});

	it("keeps the status fill on the whole box after the run and colors commands as shell syntax", () => {
		const component = new ToolExecutionComponent(
			"bash",
			"fill",
			{ command: 'echo "ok" | sort', i: "Ordenar" },
			{},
			withBuiltInRenderers("bash", undefined),
			{ requestRender() {} } as TUI,
			"/tmp",
		);
		const boxLines = () => component.render(80).filter((line) => /[┌│└├]/.test(stripAnsi(line)));
		const filled = (token: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg") =>
			boxLines().every((line) => line.includes(theme.getBgAnsi(token)));
		component.markExecutionStarted();
		expect(filled("toolPendingBg")).toBe(true);
		const rows = [{ condition: "", commands: ['echo "ok"', "sort"], result: { kind: "done", codes: [0, 0], ms: 1 } }];
		component.updateResult({ content: [{ type: "text", text: "ok" }], details: { rows }, isError: false });
		// The fill stays after a success, as it does in the HTML export, and the status heads the top border.
		expect(filled("toolSuccessBg")).toBe(true);
		expect(stripAnsi(boxLines()[0] ?? "")).toMatch(/^ ┌ ✓ {2}Ordenar ─+┐ $/);
		const highlighted = highlightCode('echo "ok"', "bash")[0] ?? "";
		expect(stripAnsi(highlighted)).toBe('echo "ok"');
		expect(highlighted).not.toBe('echo "ok"');
		expect(component.render(80).join("\n")).toContain(highlighted);
		component.updateResult({ content: [{ type: "text", text: "boom" }], details: { rows }, isError: true });
		expect(filled("toolErrorBg")).toBe(true);
		expect(filled("toolSuccessBg")).toBe(false);
	});
});
