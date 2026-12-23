import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import type { ExtensionUIContext, ToolRenderContext } from "../../src/core/extensions/types.ts";
import { KeybindingsManager } from "../../src/core/terminal/keybindings.ts";
import { BUILTIN_SLASH_COMMANDS } from "../../src/core/terminal/slash-commands.ts";
import { showTasks } from "../../src/core/tools/renderers/conversation.ts";
import { tasklist } from "../../src/core/tools/tasklist.ts";
import { builtInExtensions } from "../../src/extensions/index.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

let home: string;
let h: Harness;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-tasklist-"));
	vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
});
afterEach(async () => {
	await h?.session.flushRunTrace();
	h?.cleanup();
	rmSync(home, { recursive: true, force: true });
});

type Task = {
	content: string;
	status: "pending" | "in_progress" | "completed" | "blocked";
	blockReason?: string;
	blockedBy?: number[];
};

async function invoke(args: Parameters<typeof fauxToolCall>[1]) {
	h.setResponses([
		fauxAssistantMessage(fauxToolCall("tasklist", args), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await h.session.prompt("tarefas");
	return getToolResult(h, "tasklist");
}

async function save(tasks: Task[]) {
	return invoke({ tasks });
}

const many: Task[] = [
	{ content: "Ler", status: "completed" },
	{ content: "Comparar", status: "in_progress" },
	{ content: "Esperar", status: "blocked", blockReason: "Aprovação" },
	...Array.from({ length: 5 }, (_, i): Task => ({ content: `Tarefa ${i + 4}`, status: "pending" })),
];

/** Opens `/tasks` in a TUI whose overlay receives `steps` (keys, or checks of the render). */
async function openPanel(
	keys: KeybindingsManager,
	steps: Array<string | ((screen: string, rows: string[]) => void)>,
	rows = 10,
) {
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(60, rows),
	});
	let opened = 0;
	const custom: ExtensionUIContext["custom"] = (factory) =>
		new Promise((resolve, reject) => {
			opened++;
			Promise.resolve(factory(tui, getThemeByName("ciel")!, keys, resolve))
				.then((view) => {
					for (const step of steps) {
						if (typeof step === "string") view.handleInput?.(step);
						else {
							const lines = view.render(60).map((line) => stripTerminalSequences(line).trimEnd());
							step(lines.join("\n"), lines);
						}
					}
				})
				.catch(reject);
		});
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom }) });
	const before = h.session.messages.length;
	await h.session.prompt("/tasks");
	expect(h.session.messages).toHaveLength(before);
	return opened;
}

it("registers only tasklist as the checklist tool and lists /tasks instead of /todos", async () => {
	expect(builtInExtensions.map((extension) => extension.name)).not.toContain("todo");
	h = await createHarness({ initialActiveToolNames: ["todo", "tasklist"] });
	expect(h.session.getToolDefinition("todo")).toBeUndefined();
	expect(h.session.getActiveToolNames()).not.toContain("todo");
	expect(h.session.getActiveToolNames()).toContain("tasklist");
	const names = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
	expect(names).toContain("tasks");
	expect(names).not.toContain("todos");
	expect(names).not.toContain("tarefas");
});

it("returns only the edited task, keeps the branch and restarts IDs on explicit clear", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	const setWidget = vi.fn();
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ setWidget }) });
	await save([many[0]]);
	const added = await invoke({ i: "Adicionar comparação", revision: 1, action: "add", content: " Comparar " });
	expect(JSON.parse(getMessageText(added))).toEqual({
		revision: 2,
		tasks: [{ id: 2, content: "Comparar", status: "pending" }],
	});
	const edited = await invoke({ revision: 2, action: "update", id: 2, status: "in_progress" });
	expect(JSON.parse(getMessageText(edited))).toEqual({ revision: 3, tasks: [{ ...many[1], id: 2 }] });
	expect(edited.details).toMatchObject({ revision: 3, lastId: 2, tasks: [many[0], { ...many[1], attempts: 1 }] });
	const beforeClear = h.sessionManager.getLeafId()!;
	const invalid: Parameters<typeof fauxToolCall>[1][] = [
		{ action: "clear" },
		{ action: "update", id: 2, content: "  " },
		{ action: "update", id: 2, tasks: [] },
		{ action: "add", content: "x", id: 3 },
		{ action: "toggle", id: 2 },
		{ id: 2, status: "completed" },
	];
	for (const args of invalid) {
		expect((await invoke({ revision: 3, ...args })).isError).toBe(true);
	}
	expect((await invoke({ i: "Consultar tarefas" })).details).toEqual(edited.details);
	const cleared = await invoke({ action: "clear", revision: 3, cancel: [2] });
	expect(cleared.details).toEqual({ revision: 4, lastId: 0, tasks: [] });
	expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", undefined);
	expect(h.session.systemPrompt).not.toContain("#2 in_progress");
	const fresh = await invoke({ action: "add", revision: 4, content: "Outro trabalho", status: "in_progress" });
	expect(fresh.details).toMatchObject({ revision: 5, lastId: 1, tasks: [{ id: 1, content: "Outro trabalho" }] });
	expect((await invoke({ action: "update", revision: 1, id: 1, status: "completed" })).isError).toBe(true);
	await invoke({ action: "update", revision: 5, id: 1, status: "completed" });
	expect((await invoke({ action: "clear", revision: 6 })).details).toEqual({ revision: 7, lastId: 0, tasks: [] });
	await h.session.navigateTree(beforeClear);
	expect((await invoke({})).details).toEqual(edited.details);
});

it("refuses arguments to /tasks like the mode commands do", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await expect(h.session.prompt("/tasks foo")).rejects.toThrow("Usage: /tasks");
	await expect(h.session.prompt("/plan extra")).rejects.toThrow("Usage: /plan");
});

it("refuses to queue /tasks behind a running turn", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await expect(h.session.followUp("/tasks")).rejects.toThrow("cannot be queued");
});

it("publishes the Tree summary in print and RPC mode, and says so when the branch is empty", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "print" });
	await h.session.prompt("/tasks");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("No tasks on this branch.");
	await save(many.slice(0, 2));
	await h.session.prompt("/tasks");
	const text = h.eventsOfType("ciel_status").at(-1)?.text;
	expect(text).toContain("Tasks 1/2");
	expect(text).toContain("✓ #1 Completed · Ler");
	expect(text).toContain("◉ #2 In progress · Comparar");
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await h.session.prompt("/tasks");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("Completed · Ler");
});

it("leaves the former /ciel prefix available to extensions", async () => {
	const handler = vi.fn();
	h = await createHarness({ extensionFactories: [(pi) => pi.registerCommand("ciel", { handler })] });
	await h.session.prompt("/ciel tarefas");
	expect(handler).toHaveBeenCalledWith("tarefas", expect.anything());
	expect(h.eventsOfType("ciel_status")).toHaveLength(0);
});

it("opens a scrollable Tree panel over the branch tasks and closes with the Esc default", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save(many);
	const opened = await openPanel(new KeybindingsManager(), [
		(screen, rows) => {
			expect(rows[0]).toMatch(/^── Tasks 1\/8 · 1 blocked ─+$/);
			expect(rows[1]).toBe("");
			expect(screen).toContain("✓ #1 Completed · Ler");
			expect(screen).toContain("◉ #2 In progress · Comparar");
			expect(screen).toContain("! #3 Blocked · Esperar");
			expect(screen).not.toContain("Tarefa 8");
			expect(rows.length).toBeLessThan(10);
		},
		"\x1b[6~",
		(screen) => {
			expect(screen).toContain("○ #8 Pending · Tarefa 8");
			expect(screen).toContain("earlier");
		},
		"\x1b[5~",
		(screen) => expect(screen).toContain("Completed · Ler"),
		"\x1b",
	]);
	expect(opened).toBe(1);
});

it("prioritizes active and blocked rows in the compact dock without changing the plan order", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save([...many.slice(3), ...many.slice(0, 3)]);
	const setWidget = vi.fn();
	const ui = createTestUiContext({ setWidget });
	for (const running of [true, false]) {
		showTasks(ui, h.sessionManager, running);
		const panel = setWidget.mock.lastCall![1](undefined, getThemeByName("ciel")!);
		const rows = panel.render(80).map(stripTerminalSequences);
		expect(rows[0]).toContain("Tasks 1/8 · 1 blocked");
		expect(rows[0].includes("updated ")).toBe(running);
		expect(rows[1]).toContain("#7 Comparar");
		expect(rows[2]).toContain("Esperar · Aprovação");
		expect(rows.at(-1)).toContain(running ? "2 more" : "4 more");
		expect(panel.render(12).every((line: string) => visibleWidth(line) <= 12)).toBe(true);
	}
	expect(
		await openPanel(new KeybindingsManager(), [
			"\r",
			(screen) => expect(screen).toContain("#1 · Pending"),
			"\x1b",
			"\x1b",
		]),
	).toBe(1);
});

it("opens task details and returns to the selected row without changing the task", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save([many[1], { ...many[2], blockedBy: [1] }]);
	await openPanel(new KeybindingsManager(), [
		"\r",
		(screen) => {
			expect(screen).toContain("#1 · In progress");
			expect(screen).toContain("Attempts: 1");
			expect(screen).toContain("Time since creation:");
		},
		"\x1b",
		"\x1b[B",
		"\r",
		(screen) => {
			expect(screen).toContain("#2 · Blocked");
			expect(screen).toContain("Reason: Aprovação");
			expect(screen).toContain("Depends on #1 · In progress · Comparar");
		},
		"\x1b",
		(screen) => expect(screen).toContain("Tasks 0/2 · 1 blocked"),
		"\x1b",
	]);
});

it("scrolls long reasons within the details view", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save([{ ...many[2], blockReason: "Aprovação ".repeat(22) }]);
	await openPanel(
		new KeybindingsManager(),
		[
			"\r",
			(screen) => expect(screen).not.toContain("Updated:"),
			"\x1b[6~",
			"\x1b[6~",
			"\x1b[6~",
			(screen, rows) => {
				expect(screen).toContain("Updated:");
				expect(rows.length).toBeLessThan(8);
			},
			"\x1b",
			"\x1b",
		],
		8,
	);
});

it("closes with the configured cancel key and not with the replaced default", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save(many);
	let closed = false;
	const keys = new KeybindingsManager({ "tui.select.cancel": "q" });
	const custom: ExtensionUIContext["custom"] = (factory) =>
		new Promise((resolve, reject) => {
			const tui = createInteractiveTui({
				tuiMode: "regular",
				showHardwareCursor: false,
				logDirectory: h.tempDir,
				terminal: new VirtualTerminal(60, 10),
			});
			Promise.resolve(
				factory(tui, getThemeByName("ciel")!, keys, (value) => {
					closed = true;
					resolve(value);
				}),
			)
				.then((view) => {
					view.handleInput?.("\x1b");
					expect(closed).toBe(false);
					expect(stripTerminalSequences(view.render(60).join("\n"))).toContain("Tasks 1/8");
					expect(view.render(12).every((line) => visibleWidth(line) <= 12)).toBe(true);
					view.handleInput?.("q");
				})
				.catch(reject);
		});
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom }) });
	await h.session.prompt("/tasks");
	expect(closed).toBe(true);
});

it("shows a message instead of a list when the branch has no tasks", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await openPanel(new KeybindingsManager(), [
		(screen) => expect(screen).toContain("No tasks on this branch."),
		"\x1b",
	]);
});

const plainTheme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as never;

function callContext(args: unknown): ToolRenderContext {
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
		keyText: () => "",
		keyHint: (_keybinding, description) => description,
	};
}

it("shows in the conversation only the tasks an update touched, and the whole list when expanded", () => {
	const before = "2026-12-23T10:00:00Z";
	const now = "2026-12-23T10:05:00.5Z";
	const task = (id: number, content: string, status: Task["status"], updatedAt: string) => ({
		id,
		content,
		status,
		createdAt: before,
		updatedAt,
	});
	const tasks = [
		task(1, "Ler", "completed", now),
		task(2, "Comparar", "in_progress", now),
		task(4, "Testar", "pending", before),
	];
	const render = (args: unknown, shown: unknown[] = tasks, expanded = false) =>
		tasklist
			.renderResult?.(
				{ content: [], details: { revision: 2, lastId: 4, tasks: shown } } as never,
				{ expanded, isPartial: false },
				plainTheme,
				callContext(args),
			)
			.render(80)
			.map((line) => line.trimEnd());
	expect(render({ tasks })).toEqual(["├─ ✓ #1 Ler", "└─ ◉ #2 Comparar"]);
	expect(render({ tasks, cancel: [3] })[0]).toBe("├─ – #3 cancelled");
	expect(render({ tasks }, tasks, true)).toEqual(["├─ ✓ #1 Ler", "├─ ◉ #2 Comparar", "└─ ○ #4 Testar"]);
	expect(render({ tasks: [], cancel: [1] }, [])).toEqual(["└─ – #1 cancelled"]);
	expect(render({ action: "update", id: 2 })).toEqual(["└─ ◉ #2 Comparar"]);
	expect(render({ action: "add" })).toEqual(["└─ ○ #4 Testar"]);
	expect(render({ action: "update", id: 2 }, tasks, true)).toEqual(render({ tasks }, tasks, true));
	expect(render({ action: "clear" }, [])).toEqual(["List cleared."]);
	// Reading the list changes nothing.
	expect(render({})).toEqual(["Tasks 1/3"]);
	expect(render({}, [])).toEqual(["No tasks on this branch."]);
});

it("renders the call with the completed count", () => {
	const render = (args: Parameters<NonNullable<typeof tasklist.renderCall>>[0]) =>
		tasklist.renderCall?.(args, plainTheme, callContext(args)).render(200).join("\n").trimEnd();
	expect(render({ tasks: many })).toBe("Tasks 1/8");
	expect(render({ tasks: [{ content: "Ler", status: "completed" }] })).toBe("Tasks 1/1");
	expect(render({})).toBe("Tasks");
	expect(render({ tasks: [] })).toBe("Tasks");
});
