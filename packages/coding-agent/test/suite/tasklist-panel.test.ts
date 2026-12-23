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

/** Opens `/tarefas` in a TUI whose overlay receives `steps` (keys, or checks of the render). */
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
	await h.session.prompt("/tarefas");
	expect(h.session.messages).toHaveLength(before);
	return opened;
}

it("registers only tasklist as the checklist tool and lists /tarefas instead of /todos", async () => {
	expect(builtInExtensions.map((extension) => extension.name)).not.toContain("todo");
	h = await createHarness({ initialActiveToolNames: ["todo", "tasklist"] });
	expect(h.session.getToolDefinition("todo")).toBeUndefined();
	expect(h.session.getActiveToolNames()).not.toContain("todo");
	expect(h.session.getActiveToolNames()).toContain("tasklist");
	const names = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
	expect(names).toContain("tarefas");
	expect(names).not.toContain("todos");
	expect(BUILTIN_SLASH_COMMANDS.find((command) => command.name === "ciel")?.argumentHint).not.toContain("tarefas");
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

it("refuses arguments to /tarefas like the mode commands do", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await expect(h.session.prompt("/tarefas foo")).rejects.toThrow("Uso: /tarefas");
	await expect(h.session.prompt("/plan extra")).rejects.toThrow("Uso: /plan");
});

it("refuses to queue /tarefas behind a running turn", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await expect(h.session.followUp("/tarefas")).rejects.toThrow("cannot be queued");
});

it("publishes the Tree summary in print and RPC mode, and says so when the branch is empty", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "print" });
	await h.session.prompt("/tarefas");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Nenhuma tarefa neste ramo.");
	await save(many.slice(0, 2));
	await h.session.prompt("/tarefas");
	const text = h.eventsOfType("ciel_status").at(-1)?.text;
	expect(text).toContain("Tarefas 1/2");
	expect(text).toContain("✓ #1 Concluída · Ler");
	expect(text).toContain("◉ #2 Em andamento · Comparar");
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await h.session.prompt("/tarefas");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("Concluída · Ler");
});

it("moves the old /ciel tarefas alias away while /ciel keeps its other commands", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await h.session.bindExtensions({ mode: "print" });
	await save(many.slice(0, 2));
	await h.session.prompt("/ciel tarefas");
	const text = h.eventsOfType("ciel_status").at(-1)?.text;
	expect(text).toContain("Uso:");
	expect(text).not.toContain("tarefas");
	expect(text).not.toContain("Concluída · Ler");
});

it("opens a scrollable Tree panel over the branch tasks and closes with the Esc default", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await save(many);
	const opened = await openPanel(new KeybindingsManager(), [
		(screen, rows) => {
			expect(rows[0]).toMatch(/^── Tarefas 1\/8 · 1 bloqueada ─+$/);
			expect(rows[1]).toBe("");
			expect(screen).toContain("✓ #1 Concluída · Ler");
			expect(screen).toContain("◉ #2 Em andamento · Comparar");
			expect(screen).toContain("! #3 Bloqueada · Esperar");
			expect(screen).not.toContain("Tarefa 8");
			expect(rows.length).toBeLessThan(10);
		},
		"\x1b[6~",
		(screen) => {
			expect(screen).toContain("○ #8 Pendente · Tarefa 8");
			expect(screen).toContain("antes");
		},
		"\x1b[5~",
		(screen) => expect(screen).toContain("Concluída · Ler"),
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
		expect(rows[0]).toContain("Tarefas 1/8 · 1 bloqueada");
		expect(rows[0].includes("atualizada há")).toBe(running);
		expect(rows[1]).toContain("#7 Comparar");
		expect(rows[2]).toContain("Esperar · Aprovação");
		expect(rows.at(-1)).toContain(running ? "mais 2" : "mais 4");
		expect(panel.render(12).every((line: string) => visibleWidth(line) <= 12)).toBe(true);
	}
	expect(
		await openPanel(new KeybindingsManager(), [
			"\r",
			(screen) => expect(screen).toContain("#1 · Pendente"),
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
			expect(screen).toContain("#1 · Em andamento");
			expect(screen).toContain("Tentativas: 1");
			expect(screen).toContain("Desde a criação:");
		},
		"\x1b",
		"\x1b[B",
		"\r",
		(screen) => {
			expect(screen).toContain("#2 · Bloqueada");
			expect(screen).toContain("Motivo: Aprovação");
			expect(screen).toContain("Depende de #1 · Em andamento · Comparar");
		},
		"\x1b",
		(screen) => expect(screen).toContain("Tarefas 0/2 · 1 bloqueada"),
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
			(screen) => expect(screen).not.toContain("Atualizada:"),
			"\x1b[6~",
			"\x1b[6~",
			"\x1b[6~",
			(screen, rows) => {
				expect(screen).toContain("Atualizada:");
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
					expect(stripTerminalSequences(view.render(60).join("\n"))).toContain("Tarefas 1/8");
					expect(view.render(12).every((line) => visibleWidth(line) <= 12)).toBe(true);
					view.handleInput?.("q");
				})
				.catch(reject);
		});
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom }) });
	await h.session.prompt("/tarefas");
	expect(closed).toBe(true);
});

it("shows a message instead of a list when the branch has no tasks", async () => {
	h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	await openPanel(new KeybindingsManager(), [
		(screen) => expect(screen).toContain("Nenhuma tarefa neste ramo."),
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
	expect(render({ tasks, cancel: [3] })[0]).toBe("├─ – #3 cancelada");
	expect(render({ tasks }, tasks, true)).toEqual(["├─ ✓ #1 Ler", "├─ ◉ #2 Comparar", "└─ ○ #4 Testar"]);
	expect(render({ tasks: [], cancel: [1] }, [])).toEqual(["└─ – #1 cancelada"]);
	expect(render({ action: "update", id: 2 })).toEqual(["└─ ◉ #2 Comparar"]);
	expect(render({ action: "add" })).toEqual(["└─ ○ #4 Testar"]);
	expect(render({ action: "update", id: 2 }, tasks, true)).toEqual(render({ tasks }, tasks, true));
	expect(render({ action: "clear" }, [])).toEqual(["Lista limpa."]);
	// Reading the list changes nothing.
	expect(render({})).toEqual(["Tarefas 1/3"]);
	expect(render({}, [])).toEqual(["Nenhuma tarefa neste ramo."]);
});

it("renders the call with the completed count", () => {
	const render = (args: Parameters<NonNullable<typeof tasklist.renderCall>>[0]) =>
		tasklist.renderCall?.(args, plainTheme, callContext(args)).render(200).join("\n").trimEnd();
	expect(render({ tasks: many })).toBe("Tarefas 1/8");
	expect(render({ tasks: [{ content: "Ler", status: "completed" }] })).toBe("Tarefas 1/1");
	expect(render({})).toBe("Tarefas");
	expect(render({ tasks: [] })).toBe("Tarefas");
});
