import { fauxAssistantMessage, fauxToolCall, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../../src/core/keybindings.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getToolResult, type Harness } from "./harness.ts";

let h: Harness;
afterEach(() => h?.cleanup());
const variants = ["question", "reload_runtime"];
const args = {
	question: "Qual?",
	options: [
		{ label: "A", description: "Primeira" },
		{ label: "B", description: "Segunda" },
	],
};

it("keeps the defaults and hides the variants without dialogs", async () => {
	h = await createHarness();
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext() });
	expect(h.session.getActiveToolNames()).toContain("ask_question");
	for (const name of variants) expect(h.session.getActiveToolNames()).not.toContain(name);
	await h.session.bindExtensions({ mode: "print" });
	for (const name of variants) expect(h.session.getToolDefinition(name)).toBeUndefined();
});

it.each([
	{ keys: ["\x1b[B", "\r"], expected: { answered: true, answer: "B", index: 2, wasCustom: false } },
	{ keys: ["\x1b[B", "\x1b[B", "\r", "x", "\r"], expected: { answered: true, answer: "x", wasCustom: true } },
	{ keys: ["\x1b[B", "\x1b[B", "\r", "\x1b", "\x1b"], expected: { answered: false } },
])("uses the inline editor and returns $expected through the session", async ({ keys, expected }) => {
	h = await createHarness({ initialActiveToolNames: variants });
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(80, 24),
	});
	const uiContext = createTestUiContext({
		custom: async (factory) =>
			new Promise((resolve, reject) => {
				Promise.resolve(factory(tui, getThemeByName("ciel")!, new KeybindingsManager(), resolve))
					.then((view) => {
						expect(stripTerminalSequences(view.render(60).join("\n"))).toContain("Primeira");
						for (const key of keys) view.handleInput?.(key);
						view.dispose?.();
					})
					.catch(reject);
			}),
	});
	await h.session.bindExtensions({ mode: "tui", uiContext });
	h.setResponses([
		fauxAssistantMessage(fauxToolCall("question", args), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await h.session.prompt("escolha");
	const result = getToolResult(h, "question");
	expect(result.isError).toBe(false);
	expect(result.details).toMatchObject(expected);
	const sections = getCurrentSystemMessage(h.session.messages)?.sections;
	expect(sections?.rules).toContain("Use question when");
	expect(sections?.rules).toContain("Call reload_runtime only");
	for (const name of variants) expect(h.session.getCallableToolNames()).not.toContain(name);
});

it("offers described choices and custom answers over interactive RPC", async () => {
	h = await createHarness({ initialActiveToolNames: variants });
	const uiContext = createTestUiContext({
		select: async (_title, options) => {
			expect(options[0]).toBe("1. A — Primeira");
			return options.at(-1);
		},
		input: async () => " outra ",
	});
	await h.session.bindExtensions({ mode: "rpc", uiContext });
	h.setResponses([
		fauxAssistantMessage(fauxToolCall("question", args), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await h.session.prompt("escolha");
	expect(getToolResult(h, "question").details).toMatchObject({ answer: "outra", wasCustom: true });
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
