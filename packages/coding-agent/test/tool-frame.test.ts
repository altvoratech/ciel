// Tool blocks share one box: status in the top border, a rule between call and result, a fill that spans every line.
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { withBuiltInRenderers } from "../src/core/tools/renderers/index.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { frameLines, ToolFrame } from "../src/modes/interactive/components/tool-frame.ts";
import { ToolGroupComponent } from "../src/modes/interactive/components/tool-group.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const FILL = "\x1b[48;5;22m";
const fill = (text: string) => `${FILL}${text}\x1b[49m`;

describe("tool frame", () => {
	beforeAll(() => initTheme("dark"));

	it("draws the title and right label in the top border and a rule between sections", () => {
		const lines = frameLines([["$ ls"], ["a", "b"]], 20, { title: "✓ 3 ms", right: "exit 0", border: (t) => t });
		expect(lines).toEqual([
			"┌ ✓ 3 ms ── exit 0 ┐",
			"│ $ ls             │",
			"├──────────────────┤",
			"│ a                │",
			"│ b                │",
			"└──────────────────┘",
		]);
		for (const line of lines) expect(visibleWidth(line)).toBe(20);
		// Without room for both labels the title wins; an empty section adds no rule.
		const narrow = frameLines([["x"], []], 12, { title: "a long title", right: "exit 0", border: (t) => t });
		expect(narrow.map((line) => stripAnsi(line))).toEqual(["┌ a long… ─┐", "│ x        │", "└──────────┘"]);
	});

	it("keeps the fill across a section that ends its own background", () => {
		const nested = `\x1b[48;5;52mdiff\x1b[49m tail`;
		const [, content] = frameLines([[nested]], 16, { title: "", border: (t) => t, bg: fill });
		// After the nested background ends, the frame's fill opens again before the rest of the line.
		expect(content).toBe(`${FILL}│ \x1b[48;5;52mdiff\x1b[49m${FILL} tail    │\x1b[49m`);
	});

	it("drops the borders on narrow widths and maps clicks on a rail to the content", () => {
		const frame = new ToolFrame();
		frame.setPad(1);
		frame.setLook({ title: "✓", border: (t) => t });
		let clicked: number | undefined;
		frame.body.addChild({
			render: (width) => [`x`.repeat(width)],
			invalidate() {},
			handleMouse: (event) => {
				clicked = event.x;
				return { handled: true };
			},
		});
		const event = { type: "click", button: "left", y: 1, screenY: 1, width: 30, height: 3 } as const;
		const lines = frame.render(30);
		expect(lines.map((line) => stripAnsi(line))[1]).toBe(` │ ${"x".repeat(24)} │ `);
		// Column 2 is the rail: the click lands on the first cell instead of being lost.
		expect(frame.handleMouse({ ...event, x: 2, screenX: 2, shift: false, alt: false, ctrl: false })?.handled).toBe(
			true,
		);
		expect(clicked).toBe(0);
		expect(frame.handleMouse({ ...event, x: 0, screenX: 0, shift: false, alt: false, ctrl: false })).toBeUndefined();
		expect(frame.render(9).map((line) => stripAnsi(line))).toEqual([` ${"x".repeat(7)} `]);
		frame.setFramed(false);
		expect(frame.render(30).map((line) => stripAnsi(line))).toEqual([` ${"x".repeat(28)} `]);
	});

	it("fills a tool group by its worst state: running, then failed, then succeeded", () => {
		const tui = { requestRender() {} } as TUI;
		const make = (id: string) => {
			const tool = new ToolExecutionComponent(
				"read",
				id,
				{ path: `${id}.ts` },
				{},
				withBuiltInRenderers("read", undefined),
				tui,
				".",
			);
			tool.setGrouped();
			return tool;
		};
		const group = new ToolGroupComponent("read");
		const first = make("a");
		const second = make("b");
		group.addTool(first);
		group.addTool(second);
		const filledWith = (token: "toolPendingBg" | "toolSuccessBg" | "toolErrorBg") =>
			group.render(60).every((line) => line.includes(theme.getBgAnsi(token)));
		expect(filledWith("toolPendingBg")).toBe(true);
		first.updateResult({ content: [{ type: "text", text: "ok" }], isError: false });
		second.updateResult({ content: [{ type: "text", text: "ok" }], isError: false });
		expect(filledWith("toolSuccessBg")).toBe(true);
		second.updateResult({ content: [{ type: "text", text: "ENOENT" }], isError: true });
		expect(filledWith("toolErrorBg")).toBe(true);
		// Rows inside a group draw no box or fill of their own.
		expect(first.render(40).some((line) => /[┌└]/.test(stripAnsi(line)))).toBe(false);
	});

	it("frames calls without a tool definition like any other block", () => {
		const tool = new ToolExecutionComponent(
			"unknown_tool",
			"u",
			{ q: 1 },
			{},
			undefined,
			{
				requestRender() {},
			} as TUI,
			".",
		);
		tool.updateResult({ content: [{ type: "text", text: "done" }], isError: false });
		const lines = tool.render(40).map((line) => stripAnsi(line));
		expect(lines[1]).toMatch(/^ ┌ ✓ ─+┐ $/);
		expect(lines.some((line) => /^ │ unknown_tool +│ $/.test(line))).toBe(true);
	});
});
