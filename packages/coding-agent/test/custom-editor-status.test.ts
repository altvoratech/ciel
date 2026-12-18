import { setKeybindings, TuiMainScreen } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("CustomEditor status bar integration", () => {
	it("renders the status bar above the editor and offsets mouse coordinates", () => {
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
		const invalidate = vi.fn();
		editor.setStatusLine({
			render: (width) => [`>_ Ciel ${width}`, "ctx 10%"],
			invalidate,
		});
		const lines = editor.render(40);
		expect(stripAnsi(lines[0] ?? "")).toBe(">_ Ciel 40");
		expect(stripAnsi(lines[1] ?? "")).toBe("ctx 10%");
		expect(stripAnsi(lines[2] ?? "")).toContain("─");
		expect(
			editor.handleMouse({
				type: "click",
				button: "left",
				x: 1,
				y: 0,
				screenX: 1,
				screenY: 0,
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
});
