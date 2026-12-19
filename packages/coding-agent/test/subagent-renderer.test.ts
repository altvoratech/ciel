import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { beforeAll, expect, it } from "vitest";
import type { ToolRenderContext } from "../src/core/extensions/types.ts";
import { subagentRenderers } from "../src/core/tools/renderers/ciel-delegate.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

beforeAll(() => initTheme("ciel"));

const plainTheme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as never;

function context(args: unknown, overrides: Partial<ToolRenderContext> = {}): ToolRenderContext {
	return {
		args,
		state: {},
		lastComponent: undefined,
		invalidate: () => {},
		toolCallId: "test",
		cwd: "/tmp",
		executionStarted: true,
		argsComplete: true,
		isPartial: false,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 0,
		framed: true,
		keyText: () => "ctrl+o",
		keyHint: (_keybinding, description) => description,
		...overrides,
	};
}

function call(args: unknown, expanded = false) {
	return subagentRenderers.renderCall!(args, plainTheme, context(args, { expanded })).render(200).join("\n");
}

const usage = (input: number, output: number, cacheRead: number, cacheWrite: number, cost: number) => ({
	input,
	output,
	cacheRead,
	cacheWrite,
	cost,
});
const child = (extra: Record<string, unknown>) => ({
	status: "ok",
	turns: 2,
	calls: 2,
	tokens: 1210,
	durationMs: 1500,
	toolCalls: [],
	usage: usage(1000, 200, 10, 0, 0.01),
	...extra,
});
const scout = child({
	agent: "scout",
	toolCalls: [
		{ name: "read", summary: "src/a.ts" },
		{ name: "grep", summary: "needle" },
	],
});
const planner = child({ agent: "planner", usage: usage(2000, 300, 20, 5, 0.02) });

function result(tasks: unknown[], answers: string[], expanded: boolean, isPartial = false) {
	const content = [{ type: "text" as const, text: JSON.stringify(answers.map((answer) => ({ answer }))) }];
	const args = { chain: tasks.map(() => ({ agent: "x", task: "y" })) };
	return subagentRenderers.renderResult!(
		{ content, details: { mode: "chain", tasks } },
		{ expanded, isPartial },
		plainTheme,
		context(args, { expanded, isPartial }),
	)
		.render(200)
		.map(stripTerminalSequences)
		.join("\n");
}

it("previews a chain with one line per step before it runs", () => {
	const text = call({
		chain: [
			{ agent: "scout", task: "look at the repository layout and list every entry point of the program" },
			{ agent: "planner", task: "plan {previous}" },
		],
	});
	expect(text).toContain("cadeia (2 passos)");
	expect(text).toContain("1. scout · look at the repository layout");
	expect(text).toContain("…");
	expect(text).toContain("2. planner · plan");
	expect(text).not.toContain("{previous}");
	expect(call({ tasks: [{ agent: "worker", task: "build" }] })).toContain("paralelo (1 tarefa)");
	expect(call({ agent: "scout", task: "look" })).toContain("scout · look");
});

it("shows the arguments in full when the call is expanded", () => {
	expect(call({ agent: "scout", task: "look" }, true)).toContain("task: look");
});

it("lists the tools of each child with their summary and the answer of each child", () => {
	const text = result([scout, planner], ["found it", "the plan"], true);
	expect(text).toContain("1. scout");
	expect(text).toContain("→ read src/a.ts");
	expect(text).toContain("→ grep needle");
	expect(text).toContain("found it");
	expect(text).toContain("2. planner");
	expect(text).toContain("the plan");
	expect(text).toContain("↑1.0k ↓200 R10 W0 $0.0100");
});

it("sums the usage of the children in the Total line", () => {
	const text = result([scout, planner], ["a", "b"], true);
	expect(
		text
			.split("\n")
			.map((line) => line.trimEnd())
			.filter((line) => line.startsWith("Total:")),
	).toEqual(["Total: ↑3.0k ↓500 R30 W5 $0.0300"]);
});

it("shows the message of a failed child collapsed and expanded", () => {
	const failed = child({ agent: "worker", status: "error", error: "provider exploded", usage: usage(0, 0, 0, 0, 0) });
	for (const expanded of [false, true]) {
		const text = result([scout, failed], ["ok", "provider exploded"], expanded);
		expect(text).toContain("worker");
		expect(text).toContain("provider exploded");
	}
});

it("shows a multi-line failure once when expanded", () => {
	const message = 'Provider error\n{"code":429}\n\nretry later';
	const failed = child({ agent: "worker", status: "error", error: message, usage: usage(0, 0, 0, 0, 0) });
	const text = result([failed], [message], true);
	const occurrences = (needle: string) => text.split(needle).length - 1;
	expect(occurrences("Provider error")).toBe(1);
	expect(occurrences("retry later")).toBe(1);
});

it("collapses to one row per child with the expand key", () => {
	const text = result([scout, planner], ["found it", "the plan"], false);
	expect(text).toContain("1. scout · concluído · 2 chamadas");
	expect(text).toContain("2. planner · concluído");
	expect(text).toContain("ctrl+o para expandir");
	expect(text).not.toContain("found it");
	expect(text).not.toContain("Total:");
});

it("shows a thrown error as text when the call produced no children", () => {
	const text = subagentRenderers.renderResult!(
		{ content: [{ type: "text", text: "Provide exactly one of agent + task, tasks or chain." }], details: undefined },
		{ expanded: false, isPartial: false },
		plainTheme,
		context({}, { isError: true }),
	)
		.render(200)
		.join("\n");
	expect(text).toContain("Provide exactly one");
});
