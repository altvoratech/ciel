import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { KeybindingsManager } from "../../src/core/keybindings.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

let home: string;
let h: Harness;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-todo-"));
	vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
});
afterEach(async () => {
	await h?.session.flushRunTrace();
	h?.cleanup();
	rmSync(home, { recursive: true, force: true });
});

async function invoke(...calls: Parameters<typeof fauxToolCall>[1][]) {
	h.setResponses([
		fauxAssistantMessage(
			calls.map((args) => fauxToolCall("todo", args)),
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("done"),
	]);
	await h.session.prompt("checklist");
	return getToolResult(h, "todo");
}

it("is opt-in, model-only and independent of tasklist", async () => {
	h = await createHarness();
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	expect(h.session.getActiveToolNames()).not.toContain("todo");
	await h.session.prompt("/todos");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("No todos");
	h.session.setActiveToolsByName(["todo", "tasklist"]);
	await invoke({ action: "add", text: "Separada" });
	expect(h.session.getCallableToolNames()).not.toContain("todo");
	expect(getCurrentTools(h.session.messages).map((t) => t.name)).toContain("todo");
	await h.session.prompt("/ciel tarefas");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("No tasks");
	await h.session.prompt("/todos");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("[ ] #1: Separada");
});

it("applies calls in turn order, preserves older snapshots and restarts IDs after clear", async () => {
	h = await createHarness({ initialActiveToolNames: ["todo"] });
	const result = await invoke(
		{ action: "add", text: "Um" },
		{ action: "add", text: "Dois" },
		{ action: "toggle", id: 1 },
		{ action: "list" },
	);
	expect(getMessageText(result)).toBe("Todos: 1/2 completed\n[x] #1: Um\n[ ] #2: Dois");
	expect(h.session.messages.find((m) => m.role === "toolResult")).toMatchObject({
		details: { todos: [{ id: 1, done: false }], nextId: 2 },
	});
	expect((await invoke({ action: "toggle", id: 1 })).details).toMatchObject({
		todos: [{ done: false }, { done: false }],
	});
	expect((await invoke({ action: "clear" })).details).toMatchObject({ todos: [], nextId: 1 });
	expect((await invoke({ action: "add", text: "Novo" })).details).toMatchObject({ todos: [{ id: 1, text: "Novo" }] });
});

it("keeps the last valid state on missing parameters, blank text and unknown IDs", async () => {
	h = await createHarness({ initialActiveToolNames: ["todo"] });
	await invoke({ action: "add", text: "Original" });
	const invalid: Parameters<typeof fauxToolCall>[1][] = [
		{ action: "add" },
		{ action: "add", text: "  " },
		{ action: "toggle" },
		{ action: "toggle", id: 9 },
	];
	for (const args of invalid) expect((await invoke(args)).isError).toBe(true);
	expect((await invoke({ action: "list" })).details).toMatchObject({
		todos: [{ text: "Original", done: false }],
		nextId: 2,
	});
});

it("restores the selected branch across modes, reload, compaction and cold resume", async () => {
	const manager = SessionManager.create(home, join(home, "sessions"));
	h = await createHarness({ sessionManager: manager, initialActiveToolNames: ["todo"] });
	await h.session.prompt("/ciel modo análise");
	expect((await invoke({ action: "add", text: "Original" })).isError).toBe(false);
	const branch = manager.getLeafId()!;
	await h.session.prompt("/ciel modo plan");
	expect((await invoke({ action: "toggle", id: 1 })).isError).toBe(false);
	await h.session.navigateTree(branch);
	await h.session.reload();
	await h.session.prompt("/todos");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("[ ] #1: Original");
	manager.appendCompaction("short", null, 10);
	await h.session.flushRunTrace();
	h.cleanup();
	h = await createHarness({
		sessionManager: SessionManager.open(manager.getSessionFile()!),
		initialActiveToolNames: ["todo"],
	});
	expect((await invoke({ action: "add", text: "Depois" })).details).toMatchObject({
		todos: [
			{ id: 1, text: "Original", done: false },
			{ id: 2, text: "Depois" },
		],
		nextId: 3,
	});
});

it.each(["\x1b", "\x03"])("shows a scrollable local panel and closes with %j", async (key) => {
	h = await createHarness({ initialActiveToolNames: ["todo"] });
	await invoke(...Array.from({ length: 6 }, (_, i) => ({ action: "add", text: `Tarefa ${i + 1}` })));
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(60, 10),
	});
	const uiContext = createTestUiContext({
		custom: async (factory) =>
			new Promise((resolve, reject) => {
				Promise.resolve(factory(tui, getThemeByName("ciel")!, new KeybindingsManager(), resolve))
					.then((view) => {
						const initial = view.render(60);
						expect(stripTerminalSequences(initial.join("\n"))).toContain("#1 Tarefa 1");
						expect(view.render(12).every((line) => visibleWidth(line) <= 12)).toBe(true);
						view.handleInput?.("\x1b[6~");
						expect(stripTerminalSequences(view.render(60).join("\n"))).toContain("#6 Tarefa 6");
						view.handleInput?.(key);
					})
					.catch(reject);
			}),
	});
	await h.session.bindExtensions({ mode: "tui", uiContext });
	const before = h.session.messages.length;
	await h.session.prompt("/todos");
	expect(h.session.messages).toHaveLength(before);
});
