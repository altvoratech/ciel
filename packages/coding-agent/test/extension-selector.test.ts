import { setKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/terminal/keybindings.ts";
import { ExtensionSelectorComponent } from "../src/modes/interactive/components/extension-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function render(selector: ExtensionSelectorComponent): string {
	return stripAnsi(selector.render(80).join("\n"));
}

function visibleOptions(output: string): string[] {
	return output
		.split("\n")
		.filter((line) => line.includes("option-"))
		.map((line) => line.trim().replace(/^→ /, ""));
}

describe("extension selector", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	it("pages approval details independently of the selected decision", () => {
		const answers: string[] = [];
		const selector = new ExtensionSelectorComponent(
			[
				"Aprovação necessária",
				"Risco: Perda de dados",
				"Motivo: Exclusão",
				`Alvo: Bash original: ${"comando longo ".repeat(100)}FIM`,
			].join("\n"),
			["refuse", "approve"],
			(value) => answers.push(value),
			() => answers.push("cancel"),
			{ kind: "approval" },
		);
		const first = render(selector);
		expect(first).toContain("Risco: Perda de dados");
		expect(first).toContain("Motivo: Exclusão");
		expect(first).toContain("Alvo: Bash original:");
		expect(first).toContain("→ Negar");
		expect(first).toContain("Permitir uma vez");
		expect(first).not.toContain("recomendado");
		expect(first).not.toContain("FIM");
		expect(first).toContain("detalhes");
		selector.handleInput("\x1b[6~");
		const last = render(selector);
		expect(last).toContain("FIM");
		expect(last).toContain("Aprovação necessária");
		expect(last).toContain("→ Negar");
		expect(answers).toEqual([]);
		selector.handleInput("\r");
		expect(answers).toEqual(["refuse"]);
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[5~");
		expect(render(selector)).toContain("→ Permitir uma vez");
		expect(render(selector)).toContain("Risco:");
		expect(selector.render(35).every((line) => visibleWidth(line) <= 35)).toBe(true);
		selector.handleInput("\r");
		expect(answers).toEqual(["refuse", "approve"]);
	});

	it("offers a branch grant only as an explicit third choice", () => {
		const answers: string[] = [];
		const selector = new ExtensionSelectorComponent(
			"Aprovação necessária",
			["refuse", "approve", "grant"],
			(value) => answers.push(value),
			() => answers.push("cancel"),
			{ kind: "approval" },
		);
		expect(render(selector)).toContain("→ Negar");
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		expect(render(selector)).toContain("→ Permitir diretório neste ramo");
		selector.handleInput("\r");
		expect(answers).toEqual(["grant"]);
	});

	it("keeps short approvals fully visible and cancels without refusing", () => {
		const answers: string[] = [];
		const selector = new ExtensionSelectorComponent(
			"Aprovação necessária\nRisco: Operação externa\nAlvo: MCP",
			["refuse", "approve"],
			(value) => answers.push(value),
			() => answers.push("cancel"),
			{ kind: "approval" },
		);
		expect(render(selector)).not.toContain("detalhes");
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b");
		expect(answers).toEqual(["cancel"]);
	});

	// #6688: long extension selectors must keep the selected option visible.
	it("windows long option lists around the selection", () => {
		const options = Array.from({ length: 15 }, (_, index) => `option-${index + 1}`);
		const selector = new ExtensionSelectorComponent(
			"Choose",
			options,
			() => {},
			() => {},
		);

		let output = render(selector);
		expect(visibleOptions(output)).toEqual(options.slice(0, 10));
		expect(output).toContain("→ option-1");
		expect(output).toContain("  (1/15)");

		for (let i = 0; i < 7; i++) selector.handleInput("\x1b[B");
		output = render(selector);
		expect(visibleOptions(output)).toEqual(options.slice(2, 12));
		expect(output).toContain("→ option-8");
		expect(output).toContain("  (8/15)");

		for (let i = 0; i < 7; i++) selector.handleInput("\x1b[B");
		output = render(selector);
		expect(visibleOptions(output)).toEqual(options.slice(5, 15));
		expect(output).toContain("→ option-15");
		expect(output).toContain("  (15/15)");
	});

	it("renders short and empty option lists without a scroll indicator", () => {
		const shortOptions = ["option-1", "option-2", "option-3"];
		const shortOutput = render(
			new ExtensionSelectorComponent(
				"Choose",
				shortOptions,
				() => {},
				() => {},
			),
		);
		expect(visibleOptions(shortOutput)).toEqual(shortOptions);
		expect(shortOutput).toContain("→ option-1");
		expect(shortOutput).not.toContain("(1/3)");

		const emptyOutput = render(
			new ExtensionSelectorComponent(
				"Choose",
				[],
				() => {},
				() => {},
			),
		);
		expect(emptyOutput).toContain("Choose");
		expect(emptyOutput).toContain("↑↓ Navegar");
		expect(emptyOutput).not.toContain("→");
	});
});
