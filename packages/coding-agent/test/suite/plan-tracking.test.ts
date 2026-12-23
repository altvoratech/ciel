import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { createCustomMessage } from "../../src/core/session/messages.ts";
import { modeEntry } from "../../src/core/session/modes/ciel-mode.ts";
import { listPlans } from "../../src/core/session/modes/ciel-plans.ts";
import { planCompleteMarkdown, planStepsEntry } from "../../src/core/session/modes/plan-mode.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import * as output from "../../src/core/terminal/output-guard.ts";
import { CustomMessageComponent } from "../../src/modes/interactive/components/custom-message.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import {
	createHarness,
	createTestUiContext,
	getMessageText,
	getToolResult,
	getUserTexts,
	type Harness,
} from "./harness.ts";

let home: string;
let h: Harness;
const draft = "Plan:\n1. Old proposal\n\n**Plano:**\n1. Inspect `index.ts`\n2) Verify behavior";
const document = "# Plano local\n\n## Objetivo\nValidar.\n\n## 1 — Testes\n\n1. Rodar os testes.";

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-plan-tracking-"));
	vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	vi.stubEnv("CIEL_RPC_HEADLESS", "0");
	vi.stubEnv("CIEL_RPC_WEB", "0");
});
afterEach(async () => {
	vi.restoreAllMocks();
	await h?.session.flushRunTrace();
	h?.cleanup();
	rmSync(home, { recursive: true, force: true });
});

async function status() {
	await h.session.prompt("/plans status");
	return h.eventsOfType("ciel_status").at(-1)?.text;
}

async function reopen() {
	const file = h.sessionManager.getSessionFile()!;
	await h.session.flushRunTrace();
	h.cleanup();
	h = await createHarness({ sessionManager: SessionManager.open(file) });
}

function persisted() {
	return SessionManager.create(home, join(home, "sessions"));
}

it("saves the reply to the library, then records its steps", async () => {
	h = await createHarness({ sessionManager: persisted() });
	await h.session.prompt("/plan");
	expect(h.session.systemPrompt).toContain("standalone `Plano:` line");
	h.setResponses([fauxAssistantMessage(`${document}\n\nPlano:\n1. Rodar os testes\n2. Conferir a saída`)]);
	await h.session.prompt("planeje");
	const [saved] = listPlans(h.tempDir);
	expect(readFileSync(saved.path, "utf8")).toContain("Plano:\n1. Rodar os testes");
	const types = h.sessionManager
		.getBranch()
		.flatMap((entry) =>
			entry.type === "custom" && entry.customType.startsWith("ciel-plan") ? [entry.customType] : [],
		);
	expect(types).toEqual(["ciel-plan", planStepsEntry]);
	expect(await status()).toBe("Plan: 0/2\n[ ] 1. Rodar os testes\n[ ] 2. Conferir a saída");
	await expect(h.session.followUp("/plans execute")).rejects.toThrow("cannot be queued");
	await h.session.prompt("/ask");
	await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");
});

it("keeps shell and writes blocked by Go even on forged calls, and executes through /plans execute", async () => {
	h = await createHarness();
	const active = h.session.getActiveToolNames();
	await h.session.prompt("/plan");
	let names: string[] = [];
	h.setResponses([
		(ctx) => {
			names = getCurrentTools(ctx.messages).map((t) => t.name);
			return fauxAssistantMessage(
				[
					fauxToolCall("write", { path: "effect", content: "x" }),
					fauxToolCall("bash", { command: "touch effect" }),
				],
				{ stopReason: "toolUse" },
			);
		},
		fauxAssistantMessage(draft),
	]);
	await h.session.prompt("planeje");
	expect(names).toEqual(expect.arrayContaining(["read", "find", "grep", "ls"]));
	for (const name of ["bash", "write"]) {
		expect(names).not.toContain(name);
		expect(getMessageText(getToolResult(h, name))).toContain("Read-only mode");
	}
	expect(existsSync(join(h.tempDir, "effect"))).toBe(false);
	expect(h.session.cielMode).toBe("plan");
	expect(await status()).not.toContain("Old proposal");
	expect(await status()).toContain("0/2");
	const disposition = vi.fn();
	h.setResponses([fauxAssistantMessage("[DONE:1]\nStep 2 is not done")]);
	await h.session.prompt("/plans execute", { preflightResult: disposition });
	expect(disposition).toHaveBeenCalledWith("started");
	expect(h.session.cielMode).toBe("build");
	expect(h.session.getActiveToolNames()).toEqual(active);
	expect(
		h.sessionManager.getBranch().findLast((e) => e.type === "custom" && e.customType === modeEntry),
	).toMatchObject({
		data: { mode: "build", steps: ["Inspect `index.ts`", "Verify behavior"] },
	});
	expect(await status()).toContain("1/2");
});

it.each(["tui", "rpc"] as const)(
	"refines in the editor and executes through one settled request in %s",
	async (mode) => {
		h = await createHarness();
		const select = vi.fn().mockResolvedValueOnce("Revise").mockResolvedValueOnce("Execute");
		const editor = vi.fn(async () => " inclua testes ");
		const setWidget = vi.fn();
		const setStatus = vi.fn();
		await h.session.bindExtensions({
			mode,
			uiContext: createTestUiContext({ select, editor, setWidget, setStatus }),
		});
		await h.session.prompt("/plan");
		let instructions: string | null | undefined;
		h.setResponses([
			fauxAssistantMessage(draft),
			fauxAssistantMessage("Plano:\n1. Revisar implementação\n2. Rodar testes"),
			(ctx) => {
				instructions = getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-mode"];
				return fauxAssistantMessage(
					[{ type: "text", text: "[DONE:1]" }, fauxToolCall("read", { path: "missing" })],
					{
						stopReason: "toolUse",
					},
				);
			},
			fauxAssistantMessage("[Done: 2]"),
		]);
		await h.session.prompt("planeje");
		expect(select).toHaveBeenCalledWith(
			"Plan: next action",
			["Stay in plan mode", "Revise", "Execute"],
			expect.anything(),
		);
		expect(editor).toHaveBeenCalledOnce();
		expect(getUserTexts(h)).toContain("inclua testes");
		expect(instructions).toContain("[DONE:n]");
		expect(instructions).not.toContain("Rodar testes");
		expect(h.session.cielMode).toBe("build");
		expect(h.eventsOfType("agent_settled")).toHaveLength(1);
		expect(h.eventsOfType("agent_start")).toHaveLength(3);
		expect(h.eventsOfType("ciel_plan_complete")).toEqual([
			{ type: "ciel_plan_complete", steps: ["Revisar implementação", "Rodar testes"] },
		]);
		expect(await status()).toContain("2/2");
		expect(h.session.systemPrompt).not.toContain("[DONE:n]");
		if (mode === "tui") {
			expect(setWidget).toHaveBeenCalledWith("ciel-plan-steps", expect.arrayContaining(["Plan: 1/2"]));
			expect(setWidget.mock.calls.findLast(([key]) => key === "ciel-plan-steps")).toEqual([
				"ciel-plan-steps",
				undefined,
			]);
			// The footer counts progress while steps remain and drops the count once the plan completes.
			const statuses = setStatus.mock.calls.filter(([key]) => key === modeEntry).map(([, text]) => text);
			expect(statuses).toContain("mode: build · plan 0/2");
			expect(statuses).toContain("mode: build · plan 1/2");
			expect(statuses.at(-1)).toBe("mode: build");
		}
	},
);

it("renders the completion card with every step", () => {
	initTheme("dark");
	const card = new CustomMessageComponent(
		createCustomMessage(
			"ciel-plan-complete",
			planCompleteMarkdown(["Revisar", "Testar"]),
			true,
			undefined,
			new Date().toISOString(),
		),
	);
	const text = card.render(60).join("\n");
	expect(text).toContain("Plan complete");
	expect(text).toContain("2/2");
	expect(text).toContain("Revisar");
	expect(text).toContain("Testar");
});

// Review focus 1: a compacted and resumed execution still counts [DONE:n] and projects the remaining steps.
it("replays progress only on the executing branch through compaction and a cold resume", async () => {
	const manager = persisted();
	h = await createHarness({ sessionManager: manager });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("[DONE:1] [DONE:90]")]);
	await h.session.prompt("planeje");
	const proposed = manager.getLeafId()!;
	await h.session.prompt("/plans execute");
	manager.appendCompaction("resumo", null, 10);
	await h.session.flushRunTrace();
	h.cleanup();
	h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
	expect(await status()).toContain("1/2");
	let remaining = "";
	h.setResponses([
		(ctx) => {
			remaining = getMessageText(ctx.messages.at(-1));
			return fauxAssistantMessage("[DONE:2]");
		},
	]);
	await h.session.prompt("continue");
	expect(remaining).toContain("2. Verify behavior");
	expect(remaining).not.toContain("Inspect");
	expect(
		h.session.messages.some((message) => message.role === "custom" && message.customType === "ciel-plan-remaining"),
	).toBe(false);
	expect(await status()).toContain("2/2");
	await h.session.navigateTree(proposed);
	expect(h.session.cielMode).toBe("plan");
	expect(await status()).toContain("0/2");
	await h.session.prompt("/build");
	expect(await status()).toContain("No tracked plan");
});

it("restores a variant B entry as Planning without tracking and never grants write", async () => {
	const manager = persisted();
	manager.appendCustomEntry(modeEntry, { mode: "plan", planB: "ask", listers: [] });
	manager.appendCustomEntry(planStepsEntry, ["Stale step"]);
	h = await createHarness({ sessionManager: manager });
	expect(h.session.cielMode).toBe("plan");
	expect(h.session.getCallableToolNames()).not.toContain("write");
	expect(h.session.getCallableToolNames()).not.toContain("bash");
	expect(await status()).toContain("No tracked plan");
	h.setResponses([fauxAssistantMessage("Plano:\n1. Not tracked")]);
	await h.session.prompt("plan");
	expect(
		h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === planStepsEntry),
	).toHaveLength(1);
	await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");
	expect(h.session.cielMode).toBe("plan");
	manager.appendCustomEntry(modeEntry, { mode: "build", planB: "build", steps: ["Stale step"] });
	manager.appendCustomEntry(modeEntry, { mode: "write" });
	await reopen();
	expect(h.session.cielMode).toBe("ask");
	expect(h.session.getCallableToolNames()).not.toContain("write");
});

it("executes a saved plan by name and tracks its steps", async () => {
	h = await createHarness({ sessionManager: persisted() });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(`${document}\n\nPlano:\n1. Rodar os testes`)]);
	await h.session.prompt("planeje");
	await h.session.prompt("/ask");
	let prompt = "";
	h.setResponses([
		(ctx) => {
			prompt = ctx.messages.map(getMessageText).join("\n");
			return fauxAssistantMessage("[DONE:1]");
		},
	]);
	await h.session.prompt("/plans execute plano local");
	expect(prompt).toContain(listPlans(h.tempDir)[0].path);
	expect(h.session.cielMode).toBe("build");
	expect(await status()).toContain("[x] 1. Rodar os testes");
	await expect(h.session.prompt("/plans execute inexistente")).rejects.toThrow("Plan not found");
});

it.each([false, true])("prints one completion line and the final result (later error: %s)", async (failure) => {
	h = await createHarness();
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage("Plan:\n1. Verify")]);
	await h.session.prompt("plan");
	h.setResponses(
		failure
			? [
					fauxAssistantMessage([{ type: "text", text: "[DONE:1]" }, fauxToolCall("read", { path: "missing" })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("", { stopReason: "error", errorMessage: "final failure" }),
				]
			: [fauxAssistantMessage("Implemented\n[DONE:1]")],
	);
	const stdout = vi.spyOn(output, "writeRawStdout").mockImplementation(() => {});
	const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
	const runtime = { session: h.session, setRebindSession: vi.fn(), dispose: vi.fn() };
	const code = await runPrintMode(runtime as unknown as Parameters<typeof runPrintMode>[0], {
		mode: "text",
		initialMessage: "/plans execute",
	});
	expect(h.eventsOfType("ciel_plan_complete")).toHaveLength(1);
	expect(code).toBe(failure ? 1 : 0);
	expect(stdout.mock.calls).toEqual(failure ? [] : [["Implemented\n[DONE:1]\n"]]);
	const done = ["Plan complete: 1/1"];
	expect(stderr.mock.calls).toEqual(failure ? [done, ["final failure"]] : [done]);
});

it.each(["dialog", "prompt"])("invalidates an obsolete proposal on %s refinement across resume", async (source) => {
	h = await createHarness({ sessionManager: persisted() });
	if (source === "dialog")
		await h.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({ select: async () => "Revise", editor: async () => "change scope" }),
		});
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("Which module?")]);
	await h.session.prompt("plan");
	if (source === "prompt") await h.session.prompt("change scope");
	expect(await status()).toContain("revision pending");
	await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");
	await reopen();
	await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");
	expect(h.session.cielMode).toBe("plan");
	h.setResponses([fauxAssistantMessage("Plan:\n1. New scope"), fauxAssistantMessage("[DONE:1]")]);
	await h.session.prompt("module X");
	await h.session.prompt("/plans\texecute");
	expect(await status()).toContain("[x] 1. New scope");
});

it.each(["command", "dialog"])("keeps the proposal when before_agent_start rejects %s execution", async (source) => {
	h = await createHarness({
		sessionManager: persisted(),
		extensionFactories: [
			(pi) => {
				pi.on("before_agent_start", (event) => {
					if (event.messageType === "user" && event.prompt === "Execute o plano aprovado.")
						event.systemPromptOptions.sections["ciel-mode"] = "invalid";
				});
			},
		],
	});
	if (source === "dialog")
		await h.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({ select: async () => "Execute" }),
		});
	await h.session.prompt("/plan");
	const tools = h.session.getActiveToolNames();
	h.setResponses([fauxAssistantMessage(draft)]);
	if (source === "command") await h.session.prompt("plan");
	await expect(h.session.prompt(source === "command" ? "/plans execute" : "plan")).rejects.toThrow(
		"Reserved system prompt section",
	);
	expect(h.session.isIdle).toBe(true);
	expect(h.session.cielMode).toBe("plan");
	expect(h.session.getActiveToolNames()).toEqual(tools);
	expect(h.session.getCallableToolNames()).not.toContain("write");
	expect(await status()).toContain("0/2");
	await reopen();
	expect(h.session.cielMode).toBe("plan");
	expect(await status()).toContain("0/2");
	h.setResponses([fauxAssistantMessage("[DONE:1]")]);
	await h.session.prompt("/plans execute");
	expect(await status()).toContain("1/2");
});

it("rejects ambiguous numbering and ignores nested lists, later sections, examples and prose", async () => {
	h = await createHarness();
	await h.session.prompt("/plan");
	for (const body of [
		"1. A\n3. B\n\nRiscos:\n1. C",
		"2. B",
		"1. A\n1. B",
		"1. A\n2.",
		"1. A\n2. /skip",
		"1. A\n 2. B",
		"1. A\nunclear\n2. B",
		"```text\n1. example\n```",
	]) {
		h.setResponses([fauxAssistantMessage(`Plan:\n${body}`)]);
		await h.session.prompt("plan");
		await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");
	}
	h.setResponses([
		fauxAssistantMessage("Plano:\n1. A\n   1. nested\n2) B\n\nRiscos:\n1. C\n~~~md\nPlan:\n1. example\n~~~"),
		fauxAssistantMessage(
			"Not done: 1\nStep 2 is done\nAll steps are complete.\nNot [DONE:1]\n`[DONE:1]`\n> [DONE:2]\n```text\n[DONE:1]\n```\n~~~\n[DONE:2]\n~~~",
		),
		fauxAssistantMessage("[DONE:1] [DONE:2]"),
	]);
	await h.session.prompt("plan");
	await h.session.prompt("/plans execute");
	expect(await status()).toBe("Plan: 0/2\n[ ] 1. A\n[ ] 2. B");
	await h.session.prompt("continue");
	expect(await status()).toContain("2/2");
	await expect(h.session.steer("/plans\tstatus")).rejects.toThrow("cannot be queued");
});

it("projects remaining work after compaction with only a custom trigger and paired tool results", async () => {
	h = await createHarness({ sessionManager: persisted() });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("[DONE:1]")]);
	await h.session.prompt("plan");
	await h.session.prompt("/plans execute");
	h.sessionManager.appendCompaction("summary", null, 10);
	await reopen();
	const contexts: string[][] = [];
	let roles: string[] = [];
	h.setResponses([
		(ctx) => {
			contexts.push(ctx.messages.map(getMessageText));
			return fauxAssistantMessage([fauxToolCall("read", { path: "missing" })], { stopReason: "toolUse" });
		},
		(ctx) => {
			contexts.push(ctx.messages.map(getMessageText));
			roles = ctx.messages.map((m) => m.role);
			return fauxAssistantMessage("[DONE:2]");
		},
	]);
	await h.session.sendCustomMessage(
		{ customType: "resume", content: "continue", display: false },
		{ triggerTurn: true },
	);
	expect(h.session.messages.some((m) => m.role === "user")).toBe(false);
	const resultIndex = roles.indexOf("toolResult");
	expect(resultIndex).toBeGreaterThan(0);
	expect(roles[resultIndex - 1]).toBe("assistant");
	expect(contexts.map((items) => items.at(-1))).toEqual(Array(2).fill("Remaining steps:\n2. Verify behavior"));
	expect(await status()).toContain("2/2");
});

it("limits only the widget, not status or the resumed execution context", async () => {
	h = await createHarness({ sessionManager: persisted() });
	const long = "漢".repeat(80);
	await h.session.prompt("/plan");
	h.setResponses([
		fauxAssistantMessage(`Plan:\n${Array.from({ length: 8 }, (_, i) => `${i + 1}. ${long}`).join("\n")}`),
	]);
	await h.session.prompt("plan");
	await reopen();
	const setWidget = vi.fn();
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ setWidget }) });
	let context = "";
	h.setResponses([
		(ctx) => {
			context = getMessageText(ctx.messages.at(-1));
			return fauxAssistantMessage("working");
		},
	]);
	await h.session.prompt("/plans execute");
	const lines: string[] = setWidget.mock.calls.find(([name]) => name === "ciel-plan-steps")![1];
	expect(lines).toHaveLength(7);
	expect(lines.at(-1)).toBe("… 3 more in /plans status");
	expect(lines.every((line) => visibleWidth(line) <= 64)).toBe(true);
	expect(await status()).toContain(`8. ${long}`);
	expect(context).toContain(`8. ${long}`);
});

it("does not elevate after an aborted selection or prompt on a non-plan", async () => {
	h = await createHarness();
	const shown = Promise.withResolvers<void>();
	const ui = createTestUiContext({
		select: async (_title, _choices, opts) => {
			shown.resolve();
			await new Promise((resolve) => opts?.signal?.addEventListener("abort", resolve, { once: true }));
			return "Execute";
		},
	});
	await h.session.bindExtensions({ mode: "rpc", uiContext: ui });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage("1. Pergunta?"), fauxAssistantMessage(draft)]);
	await h.session.prompt("pergunta");
	const run = h.session.prompt("planeje");
	await shown.promise;
	await h.session.prompt("/ask");
	expect(h.session.cielMode).toBe("plan");
	await h.session.abort();
	await run;
	expect(h.session.cielMode).toBe("ask");
	expect(h.eventsOfType("agent_settled").at(-1)?.aborted).toBe(true);
});

it("releases the run when aborted while the refinement editor is open", async () => {
	h = await createHarness();
	const opened = Promise.withResolvers<void>();
	const ui = createTestUiContext({
		select: async () => "Revise",
		// Like the TUI and RPC editors: the dialog signal closes it, resolving without text.
		editor: (_title, _prefill, opts) =>
			new Promise((resolve) => {
				opened.resolve();
				opts?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
			}),
	});
	await h.session.bindExtensions({ mode: "tui", uiContext: ui });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft)]);
	const run = h.session.prompt("planeje");
	await opened.promise;
	await h.session.abort();
	await run;
	expect(h.session.isIdle).toBe(true);
	expect(h.session.cielMode).toBe("plan");
	expect(getUserTexts(h)).toEqual(["planeje"]);
});
