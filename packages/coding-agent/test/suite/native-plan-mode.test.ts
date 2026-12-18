import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { listPlans } from "../../src/core/ciel-plans.ts";
import * as output from "../../src/core/output-guard.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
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
const draft = "Plan:\n1. Old proposal\n\n**Plan:**\n1. Inspect `index.ts`\n2) Verify behavior";

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-plan-b-"));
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
	await h.session.prompt("/plan status");
	return h.eventsOfType("ciel_status").at(-1)?.text;
}

it("keeps A independent, restores the prior mode and does not take over /todos", async () => {
	h = await createHarness();
	await h.session.prompt("/ciel modo plan");
	const original = h.session.systemPrompt;
	expect(original).not.toContain("variant B");
	await h.session.prompt("/plan");
	expect(h.session.systemPrompt).toContain("variant B");
	await h.session.prompt("/todos");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).not.toContain("Plano B");
	await h.session.prompt("/plan");
	expect(h.session.systemPrompt).toEqual(original);
	await h.session.prompt("/ciel modo ask");
	await h.session.prompt("/plan");
	await h.session.prompt("/plan off");
	expect(h.session.cielMode).toBe("ask");
	await expect(h.session.followUp("/plan executar")).rejects.toThrow("cannot be queued");
	await expect(h.session.prompt("/plan executar")).rejects.toThrow("Nenhum plano B");
});

it("keeps shell and writes blocked by Go even on forged calls, and requires explicit execution in print", async () => {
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
	await h.session.prompt("/plan executar", { preflightResult: disposition });
	expect(disposition).toHaveBeenCalledWith("started");
	expect(h.session.getActiveToolNames()).toEqual(active);
	expect(await status()).toContain("1/2");
});

it.each(["tui", "rpc"] as const)("refines and executes through one settled request in %s", async (mode) => {
	h = await createHarness();
	const select = vi
		.fn()
		.mockResolvedValueOnce("Refinar o plano")
		.mockResolvedValueOnce("Executar o plano em Implementação");
	const setWidget = vi.fn();
	await h.session.bindExtensions({
		mode,
		uiContext: createTestUiContext({ select, setWidget, input: async () => " inclua testes " }),
	});
	await h.session.prompt("/plan");
	let instructions: string | null | undefined;
	h.setResponses([
		fauxAssistantMessage(draft),
		fauxAssistantMessage("Plano:\n1. Revisar implementação\n2. Rodar testes"),
		(ctx) => {
			instructions = getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-mode"];
			return fauxAssistantMessage([{ type: "text", text: "[DONE:1]" }, fauxToolCall("read", { path: "missing" })], {
				stopReason: "toolUse",
			});
		},
		fauxAssistantMessage("[Done: 2]"),
	]);
	await h.session.prompt("planeje");
	expect(getUserTexts(h)).toContain("inclua testes");
	expect(instructions).toContain("[DONE:n]");
	expect(instructions).not.toContain("Rodar testes");
	expect(h.session.cielMode).toBe("build");
	expect(h.eventsOfType("agent_settled")).toHaveLength(1);
	expect(h.eventsOfType("agent_start")).toHaveLength(3);
	expect(await status()).toContain("2/2");
	expect(h.session.systemPrompt).not.toContain("[DONE:n]");
	if (mode === "tui") {
		expect(setWidget).toHaveBeenCalledWith("ciel-plan-steps", expect.arrayContaining(["Plano B: 1/2"]));
		expect(setWidget).toHaveBeenLastCalledWith("ciel-plan-steps", undefined);
	}
});

it("replays progress only on the executing branch through compaction and a cold resume", async () => {
	const manager = SessionManager.create(home, join(home, "sessions"));
	h = await createHarness({ sessionManager: manager });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("[DONE:1] [DONE:90]")]);
	await h.session.prompt("planeje");
	const proposed = manager.getLeafId()!;
	await h.session.prompt("/plan executar");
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
	await h.session.prompt("/ciel modo build");
	expect(await status()).toContain("desativado");
});

async function reopen() {
	const file = h.sessionManager.getSessionFile()!;
	await h.session.flushRunTrace();
	h.cleanup();
	h = await createHarness({ sessionManager: SessionManager.open(file) });
}

it.each([false, true])("prints the final result even after completion (later error: %s)", async (failure) => {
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
		initialMessage: "/plan executar",
	});
	expect(h.eventsOfType("ciel_plan_complete")).toHaveLength(1);
	expect(code).toBe(failure ? 1 : 0);
	expect(stdout.mock.calls).toEqual(failure ? [] : [["Implemented\n[DONE:1]\n"]]);
	expect(stderr.mock.calls).toEqual(failure ? [["final failure"]] : []);
});

it.each(["dialog", "prompt"])("invalidates an obsolete proposal on %s refinement across resume", async (source) => {
	h = await createHarness({ sessionManager: SessionManager.create(home, join(home, "sessions")) });
	if (source === "dialog")
		await h.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({ select: async () => "Refinar o plano", input: async () => "change scope" }),
		});
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("Which module?")]);
	await h.session.prompt("plan");
	if (source === "prompt") await h.session.prompt("change scope");
	expect(await status()).toContain("revisão pendente");
	await expect(h.session.prompt("/plan executar")).rejects.toThrow("Nenhum plano B");
	await reopen();
	await expect(h.session.prompt("/plan executar")).rejects.toThrow("Nenhum plano B");
	expect(h.session.cielMode).toBe("plan");
	h.setResponses([fauxAssistantMessage("Plan:\n1. New scope"), fauxAssistantMessage("[DONE:1]")]);
	await h.session.prompt("module X");
	await h.session.prompt("/plan\texecutar");
	expect(await status()).toContain("[x] 1. New scope");
});

it.each(["command", "dialog"])("keeps the proposal when before_agent_start rejects %s execution", async (source) => {
	h = await createHarness({
		sessionManager: SessionManager.create(home, join(home, "sessions")),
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
			uiContext: createTestUiContext({ select: async () => "Executar o plano em Implementação" }),
		});
	await h.session.prompt("/plan");
	const tools = h.session.getActiveToolNames();
	h.setResponses([fauxAssistantMessage(draft)]);
	if (source === "command") await h.session.prompt("plan");
	await expect(h.session.prompt(source === "command" ? "/plan executar" : "plan")).rejects.toThrow(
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
	await h.session.prompt("/plan executar");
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
		await expect(h.session.prompt("/plan executar")).rejects.toThrow("Nenhum plano B");
	}
	h.setResponses([
		fauxAssistantMessage("Plano:\n1. A\n   1. nested\n2) B\n\nRiscos:\n1. C\n~~~md\nPlan:\n1. example\n~~~"),
		fauxAssistantMessage(
			"Not done: 1\nStep 2 is done\nAll steps are complete.\nNot [DONE:1]\n`[DONE:1]`\n> [DONE:2]\n```text\n[DONE:1]\n```\n~~~\n[DONE:2]\n~~~",
		),
		fauxAssistantMessage("[DONE:1] [DONE:2]"),
	]);
	await h.session.prompt("plan");
	await h.session.prompt("/plan executar");
	expect(await status()).toBe("Plano B: 0/2\n[ ] 1. A\n[ ] 2. B");
	await h.session.prompt("continue");
	expect(await status()).toContain("2/2");
	await expect(h.session.steer("/plan\tstatus")).rejects.toThrow("cannot be queued");
	await expect(h.session.prompt("/plan executar now")).rejects.toThrow("Uso: /plan");
});

it("projects remaining work after compaction with only a custom trigger and paired tool results", async () => {
	h = await createHarness({ sessionManager: SessionManager.create(home, join(home, "sessions")) });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(draft), fauxAssistantMessage("[DONE:1]")]);
	await h.session.prompt("plan");
	await h.session.prompt("/plan executar");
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
	h = await createHarness({ sessionManager: SessionManager.create(home, join(home, "sessions")) });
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
	await h.session.prompt("/plan executar");
	const lines: string[] = setWidget.mock.calls.find(([name]) => name === "ciel-plan-steps")![1];
	expect(lines).toHaveLength(7);
	expect(lines.every((line) => visibleWidth(line) <= 64)).toBe(true);
	expect(await status()).toContain(`8. ${long}`);
	expect(context).toContain(`8. ${long}`);
});

it("preserves A autosave, manual save, export and recovery across persisted A/B/A", async () => {
	h = await createHarness({ sessionManager: SessionManager.create(home, join(home, "sessions")) });
	const markdown = "# Plano local\n\n## Objetivo\nValidar.\n\n## Fase 1 — Testes\n\n1. Rodar os testes.";
	await h.session.prompt("/ciel modo plan");
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage(`${markdown}\n\nPlan:\n1. Only B`)]);
	await h.session.prompt("plan");
	expect(listPlans(h.tempDir)).toEqual([]);
	await reopen();
	expect(await status()).toContain("Only B");
	expect(listPlans(h.tempDir)).toEqual([]);
	await h.session.prompt("/plan");
	await reopen();
	expect(h.session.cielMode).toBe("plan");
	expect(h.session.systemPrompt).not.toContain("variant B");
	h.setResponses([fauxAssistantMessage(markdown), fauxAssistantMessage("More details?")]);
	await h.session.prompt("plan A");
	expect(listPlans(h.tempDir)).toHaveLength(1);
	await h.session.prompt("follow-up");
	await h.session.prompt("/plano salvar copia");
	expect(listPlans(h.tempDir)).toHaveLength(2);
	await h.session.prompt("/plano exportar entrega");
	expect(readFileSync(join(h.tempDir, "plan", "entrega.md"), "utf8")).toBe(`${markdown}\n`);
	h.sessionManager.appendCompaction("summary", null, 10);
	await reopen();
	await h.session.prompt("/plano abrir");
	expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe(markdown);
});

it("does not elevate after an aborted selection or prompt on a non-plan", async () => {
	h = await createHarness();
	const shown = Promise.withResolvers<void>();
	const ui = createTestUiContext({
		select: async (_title, _choices, opts) => {
			shown.resolve();
			await new Promise((resolve) => opts?.signal?.addEventListener("abort", resolve, { once: true }));
			return "Executar o plano em Implementação";
		},
	});
	await h.session.bindExtensions({ mode: "rpc", uiContext: ui });
	await h.session.prompt("/plan");
	h.setResponses([fauxAssistantMessage("1. Pergunta?"), fauxAssistantMessage(draft)]);
	await h.session.prompt("pergunta");
	const run = h.session.prompt("planeje");
	await shown.promise;
	await expect(h.session.prompt("/plan off")).rejects.toThrow("ociosa");
	await h.session.abort();
	await run;
	expect(h.session.cielMode).toBe("plan");
	expect(h.eventsOfType("agent_settled").at(-1)?.aborted).toBe(true);
});
