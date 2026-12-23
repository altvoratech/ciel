import { fauxAssistantMessage, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import type { ExtensionUIContext, ToolRenderContext } from "../../src/core/extensions/types.ts";
import { KeybindingsManager } from "../../src/core/terminal/keybindings.ts";
import { askQuestion } from "../../src/core/tools/ask-question.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName, initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getToolResult, type Harness } from "./harness.ts";

let h: Harness;
// The inline editor draws with the global theme.
beforeAll(() => initTheme("ciel"));
afterEach(() => h?.cleanup());
const variants = ["reload_runtime"];
const args = {
	question: "Qual?",
	options: [
		{ label: "A", description: "Primeira" },
		{ label: "B", description: "Segunda" },
	],
};
const suggested = {
	question: "Qual?",
	options: [
		{ label: "A", description: "Primeira", recommended: false },
		{ label: "B", description: "Segunda", recommended: false },
		{ label: "C", description: "Mais segura", recommended: true },
	],
};
const many: Parameters<typeof fauxToolCall>[1] = {
	questions: [
		{ id: "db", question: "Banco?", options: [{ label: "pg", description: "Postgres" }, { label: "sqlite" }] },
		{ id: "nome", question: "Nome?" },
	],
};
const down = "\x1b[B";
const left = "\x1b[D";
const right = "\x1b[C";
const esc = "\x1b";
type Step = string | ((screen: string) => void);

/** Binds a TUI whose inline dialog receives `steps`: keys, or checks of the current render. */
async function inTui(steps: Step[]) {
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(80, 24),
	});
	const custom: ExtensionUIContext["custom"] = (factory) =>
		new Promise((resolve, reject) => {
			Promise.resolve(factory(tui, getThemeByName("ciel")!, new KeybindingsManager(), resolve))
				.then((view) => {
					for (const step of steps) {
						if (typeof step === "string") view.handleInput?.(step);
						else step(stripTerminalSequences(view.render(60).join("\n")));
					}
					view.dispose?.();
				})
				.catch(reject);
		});
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom }) });
}

async function ask(toolArgs: Parameters<typeof fauxToolCall>[1]) {
	h.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_question", toolArgs), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await h.session.prompt("escolha");
	return getToolResult(h, "ask_question");
}

function renderContext(toolArgs: unknown, isError = false): ToolRenderContext {
	return {
		args: toolArgs,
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
		isError,
		durationMs: undefined,
		outputPad: 0,
		framed: true,
		keyText: () => "",
		keyHint: (_keybinding, description) => description,
	};
}

// The real ciel theme: renderers take a Theme, and their output is compared without terminal sequences.
const plainTheme = getThemeByName("ciel")!;

it("keeps ask_question as the only question tool and hides reload_runtime without dialogs", async () => {
	h = await createHarness();
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext() });
	expect(h.session.getActiveToolNames()).toContain("ask_question");
	expect(h.session.getToolDefinition("question")).toBeUndefined();
	for (const name of variants) expect(h.session.getActiveToolNames()).not.toContain(name);
	await h.session.bindExtensions({ mode: "print" });
	for (const name of [...variants, "ask_question"]) expect(h.session.getToolDefinition(name)).toBeUndefined();
});

it.each([
	{ name: "a choice", steps: [down, "\r"], expected: { answered: true, answer: "B", index: 2, wasCustom: false } },
	{
		name: "a written answer",
		steps: [down, down, "\r", (s: string) => expect(s).toContain("Sua resposta"), "x", "\r"],
		expected: { answered: true, answer: "x", wasCustom: true },
	},
	{ name: "a skip", steps: [down, down, "\r", esc, esc], expected: { answered: false } },
])("shows descriptions and returns $name from the inline dialog", async ({ steps, expected }) => {
	h = await createHarness();
	await inTui([(screen) => expect(screen).toContain("Primeira"), ...steps]);
	const result = await ask(args);
	expect(result.isError).toBe(false);
	expect(result.details).toEqual(expected);
});

it("shows the recommendation first in the dialog and transcript but returns the plain label", async () => {
	h = await createHarness();
	await inTui([
		(screen) => {
			expect(screen).toContain("> 1. C (recomendado)");
			expect(screen).toMatch(/Mais segura\s+2\. A\s+Primeira\s+3\. B\s+Segunda\s+4\. Escrever outra resposta/);
		},
		"\r",
	]);
	expect((await ask(suggested)).details).toEqual({ answered: true, answer: "C", index: 1, wasCustom: false });
	const call = askQuestion.renderCall(suggested, plainTheme, renderContext(suggested)).render(200);
	expect(stripTerminalSequences(call.join("\n"))).toContain(
		"1. C (recomendado), 2. A, 3. B, 4. Escrever outra resposta",
	);
});

it("keeps each recommendation local to its tab and lets the user choose another answer", async () => {
	h = await createHarness();
	await inTui([
		"\r",
		down,
		"\r",
		(screen) => {
			expect(screen).toContain("one: 1. C (recomendado)");
			expect(screen).toContain("two: 2. A");
		},
		"\r",
	]);
	const result = await ask({
		questions: [
			{ id: "one", ...suggested },
			{ id: "two", ...suggested, allowOther: false },
		],
	});
	expect(result.details).toEqual({
		answers: [
			{ id: "one", answer: "C", index: 1, wasCustom: false },
			{ id: "two", answer: "A", index: 2, wasCustom: false },
		],
	});
});

it("rejects conflicting recommendations before opening RPC and preserves displayed indices", async () => {
	h = await createHarness();
	const select = vi.fn(async (_title: string, options: string[]) => options[1]);
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select }) });
	expect(
		(await ask({ ...args, options: args.options.map((option) => ({ ...option, recommended: true })) })).isError,
	).toBe(true);
	expect(select).not.toHaveBeenCalled();
	expect((await ask(suggested)).details).toEqual({ answered: true, answer: "A", index: 2, wasCustom: false });
	expect(select.mock.calls[0][1]).toEqual([
		"1. C (recomendado) — Mais segura",
		"2. A — Primeira",
		"3. B — Segunda",
		"4. Escrever outra resposta",
	]);
});

it("collects several questions in tabs with a review that names the unanswered ones", async () => {
	h = await createHarness();
	await inTui([
		(screen) => expect(screen).toContain("Postgres"),
		"\r",
		right,
		(screen) => {
			expect(screen).toContain("Revisão");
			expect(screen).toContain("db: 1. pg");
			expect(screen).toContain("Sem resposta: nome");
		},
		"\r",
		left,
		"\r",
		"x",
		"\r",
		(screen) => expect(screen).not.toContain("Sem resposta"),
		"\r",
	]);
	const result = await ask(many);
	expect(result.isError).toBe(false);
	expect(result.details).toEqual({
		answers: [
			{ id: "db", answer: "pg", index: 1, wasCustom: false },
			{ id: "nome", answer: "x", wasCustom: true },
		],
	});
});

it("closes the inline dialog when the run is aborted", async () => {
	h = await createHarness();
	const opened = Promise.withResolvers<void>();
	let closed: unknown = "open";
	const custom: ExtensionUIContext["custom"] = async (factory) => {
		const { promise, resolve } = Promise.withResolvers<never>();
		const tui = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: h.tempDir,
			terminal: new VirtualTerminal(80, 24),
		});
		const view = await factory(tui, getThemeByName("ciel")!, new KeybindingsManager(), (value) => {
			closed = value;
			resolve(value as never);
		});
		opened.resolve();
		const value = await promise;
		view.dispose?.();
		return value;
	};
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom }) });
	h.setResponses([fauxAssistantMessage(fauxToolCall("ask_question", many), { stopReason: "toolUse" })]);
	const run = h.session.prompt("escolha");
	await opened.promise;
	await h.session.abort();
	await run;
	expect(closed).toBeUndefined();
	expect(h.session.isStreaming).toBe(false);
});

it("offers described choices and custom answers over interactive RPC", async () => {
	h = await createHarness();
	const select = vi.fn(async (_title: string, options: string[]) => {
		expect(options).toEqual(["1. A — Primeira", "2. B — Segunda", "3. Escrever outra resposta"]);
		return options.at(-1);
	});
	await h.session.bindExtensions({
		mode: "rpc",
		uiContext: createTestUiContext({ select, input: async () => " outra " }),
	});
	expect((await ask(args)).details).toEqual({ answered: true, answer: "outra", wasCustom: true });
});

it("asks several questions in sequence over interactive RPC", async () => {
	h = await createHarness();
	const select = vi.fn(async (_title: string, options: string[]) => options[0]);
	const input = vi.fn(async () => "x");
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select, input }) });
	expect((await ask(many)).details).toEqual({
		answers: [
			{ id: "db", answer: "pg", index: 1, wasCustom: false },
			{ id: "nome", answer: "x", wasCustom: true },
		],
	});
	expect(select.mock.calls[0][0]).toContain("(1/2) · Banco?");
	expect(select.mock.calls[0][1]).toEqual(["1. pg — Postgres", "2. sqlite", "3. Escrever outra resposta"]);
	expect(input.mock.calls[0]).toEqual(expect.arrayContaining([expect.stringContaining("(2/2) · Nome?")]));
});

it("refuses several questions in headless RPC with a reason instead of waiting", async () => {
	vi.stubEnv("CIEL_RPC_HEADLESS", "1");
	h = await createHarness();
	const select = vi.fn();
	const input = vi.fn();
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select, input }) });
	const result = await ask(many);
	expect(result.isError).toBe(true);
	expect(JSON.stringify(result.content)).toContain("dialogs");
	expect(select).not.toHaveBeenCalled();
	expect(input).not.toHaveBeenCalled();
});

it("rejects a call with both or neither question forms", async () => {
	h = await createHarness();
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	for (const bad of [{ ...many, question: "Qual?" }, {}]) {
		const result = await ask(bad);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain("Use question ou questions.");
	}
});

it("renders the question with numbered options and each kind of answer", () => {
	const call = askQuestion
		.renderCall(args, plainTheme, renderContext(args))
		.render(200)
		.map(stripTerminalSequences)
		.join("\n");
	expect(call).toContain("Qual?");
	expect(call).toContain("1. A, 2. B, 3. Escrever outra resposta");
	const result = (details: unknown) =>
		askQuestion
			.renderResult({ content: [], details }, { expanded: false, isPartial: false }, plainTheme, renderContext(args))
			.render(200)
			.map(stripTerminalSequences)
			.join("\n");
	expect(result({ answered: true, answer: "B", index: 2, wasCustom: false })).toContain("2. B");
	expect(result({ answered: true, answer: "livre", wasCustom: true })).toContain("(escrita) livre");
	expect(result({ answered: false })).toContain("Cancelada");
	expect(result({ answers: [{ id: "db" }, { id: "nome" }] })).toContain("Cancelada");
	const multi = result({ answers: [{ id: "db", answer: "pg", index: 1, wasCustom: false }, { id: "nome" }] });
	expect(multi).toContain("db: 1. pg");
	expect(multi).toContain("nome: Sem resposta");
});

it("discards a pending reload when the user aborts the run", async () => {
	h = await createHarness({ initialActiveToolNames: variants });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	const reload = vi.spyOn(h.session, "reload");
	let abort: Promise<void> | undefined;
	h.session.subscribe((event) => {
		if (event.type === "tool_execution_end") abort = h.session.abort();
	});
	h.setResponses([fauxAssistantMessage(fauxToolCall("reload_runtime", {}), { stopReason: "toolUse" })]);
	await h.session.prompt("recarregue");
	expect(abort).toBeDefined();
	await abort;
	h.setResponses([fauxAssistantMessage("done")]);
	await h.session.prompt("continue");
	expect(reload).not.toHaveBeenCalled();
});

it("reloads once after settling without injecting a user message and keeps both native tools", async () => {
	h = await createHarness({ initialActiveToolNames: variants });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	const events: string[] = [];
	const original = h.session.reload.bind(h.session);
	const reload = vi.spyOn(h.session, "reload").mockImplementation(async () => {
		events.push("reload");
		await original();
	});
	h.session.subscribe((event) => {
		if (event.type === "agent_settled" || event.type === "tool_execution_end") events.push(event.type);
	});
	const before = h.session.extensionRunner;
	h.setResponses([
		(ctx) => {
			expect(getCurrentTools(ctx.messages).map((t) => t.name)).toEqual(variants);
			return fauxAssistantMessage(fauxToolCall("reload_runtime", {}), { stopReason: "toolUse" });
		},
	]);
	await h.session.prompt("recarregue");
	expect(events).toEqual(["tool_execution_end", "agent_settled", "reload"]);
	expect(reload).toHaveBeenCalledOnce();
	expect(h.session.extensionRunner).not.toBe(before);
	expect(h.session.messages.filter((m) => m.role === "user")).toHaveLength(1);
	expect(getToolResult(h, "reload_runtime").isError).toBe(false);
	expect(h.session.getActiveToolNames()).toEqual(variants);
	h.setResponses([fauxAssistantMessage("done")]);
	await h.session.prompt("continue");
	expect(reload).toHaveBeenCalledOnce();
	await h.session.prompt("/reload-runtime");
	expect(reload).toHaveBeenCalledTimes(2);
});
