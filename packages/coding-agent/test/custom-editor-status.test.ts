import { setKeybindings, TuiMainScreen, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/terminal/keybindings.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("CustomEditor status bar integration", () => {
	it("renders the status bar below the editor and keeps clicks on it from moving the cursor", () => {
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
		const invalidate = vi.fn();
		editor.setStatusLine({
			render: (width) => [`~/project ${width}`, "ctx 10%"],
			invalidate,
		});
		const lines = editor.render(40).map((line) => stripAnsi(line));
		expect(lines[0]).toMatch(/^╭─+╮$/);
		expect(lines.at(-3)).toMatch(/^╰─+╯$/);
		expect(lines.slice(-2)).toEqual(["~/project 40", "ctx 10%"]);
		expect(
			editor.handleMouse({
				type: "click",
				button: "left",
				x: 1,
				y: lines.length - 1,
				screenX: 1,
				screenY: lines.length - 1,
				width: 40,
				height: 20,
				shift: false,
				alt: false,
				ctrl: false,
			}),
		).toEqual({ handled: true, focus: true });
		editor.invalidate();
		expect(invalidate).toHaveBeenCalled();
	});

	it("keeps the input inside a closed box and maps clicks through its rails", () => {
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
		editor.setStatusLine({ render: () => ["status"], invalidate: () => {} });
		editor.setText("hello\n界界界界界界界界界界界界界界界界界界界界界界界界界界界界");
		for (const width of [20, 21, 40, 200]) {
			const lines = editor.render(width).map((line) => stripAnsi(line));
			expect(lines.at(-1)).toBe("status");
			const box = lines.slice(0, -1);
			for (const line of box) expect(visibleWidth(line)).toBe(width);
			expect(box[0]).toMatch(/^╭─+╮$/);
			expect(box.at(-1)).toMatch(/^╰─+╯$/);
			for (const line of box.slice(1, -1)) expect(line).toMatch(/^│ .* │$/);
			expect(box[1]).toMatch(/^│ hello +│$/);
		}
		editor.render(40);
		const click = {
			type: "click",
			button: "left",
			y: 1,
			screenY: 1,
			width: 40,
			height: 20,
			shift: false,
			alt: false,
			ctrl: false,
		} as const;
		// Column 2 is the first text cell, inside the rail and its space.
		editor.handleMouse({ ...click, x: 2, screenX: 2 });
		expect(editor.getCursor()).toEqual({ line: 0, col: 0 });
		editor.handleMouse({ ...click, x: 5, screenX: 5 });
		expect(editor.getCursor()).toEqual({ line: 0, col: 3 });
		// Too narrow for a box: the plain rules remain.
		expect(stripAnsi(editor.render(19)[0] ?? "")).toBe("─".repeat(19));
	});

	it("draws the brand, project and mode in the top border and drops what does not fit", () => {
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
		editor.setStatusLine({ render: () => ["status"], invalidate: () => {} });
		editor.setBorderTitle(() => ({
			left: [">_ Ciel · ciel", "ciel"],
			right: ["mode: plan · instructions: qwen", "mode: plan"],
		}));
		const top = (width: number) => stripAnsi(editor.render(width)[0] ?? "");
		expect(top(80)).toMatch(/^╭─ >_ Ciel · ciel ─+ mode: plan · instructions: qwen ─╮$/);
		expect(top(40)).toMatch(/^╭─ >_ Ciel · ciel ─+ mode: plan ─╮$/);
		expect(top(24)).toMatch(/^╭─ ciel ─+╮$/);
		for (const width of [20, 24, 40, 80]) expect(visibleWidth(top(width))).toBe(width);
		// Without a box there is no title.
		expect(top(19)).toBe("─".repeat(19));
		editor.setBorderTitle(undefined);
		expect(top(80)).toMatch(/^╭─+╮$/);
	});
});
