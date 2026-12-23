import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { getPlansDir, listPlans } from "../../src/core/session/modes/ciel-plans.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createHarness, createTestUiContext, type Harness } from "./harness.ts";

const plan = "# Plano local\n\n## Objetivo\nValidar.\n\n## Fase 1 — Testes\n\n1. Rodar os testes.";

describe("Plan autosave", () => {
	let home: string;
	let h: Harness;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "ciel-plans-"));
		vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	});
	afterEach(() => {
		h?.cleanup();
		rmSync(home, { recursive: true, force: true });
	});

	async function start(persist = true) {
		const sessionManager = persist
			? SessionManager.create(home, join(home, "sessions"))
			: SessionManager.inMemory(home);
		h = await createHarness({ sessionManager });
		await h.session.prompt("/ciel modo plan");
	}

	it("saves the final reply, not intermediate calls, and restores the reference after compaction and resume", async () => {
		await start();
		const notify = vi.fn();
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ notify }) });
		const before = h.sessionManager.getLeafId()!;
		h.setResponses([
			fauxAssistantMessage(
				[{ type: "text", text: plan.replace("local", "parcial") }, fauxToolCall("read", { path: "missing" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(plan),
		]);
		await h.session.prompt("planeje");
		const plans = listPlans(h.tempDir);
		expect(plans).toHaveLength(1);
		expect(plans[0].scope).toBe("library");
		expect(readFileSync(plans[0].path, "utf8")).toBe(`${plan}\n`);
		expect(existsSync(join(h.tempDir, "plan"))).toBe(false);
		expect(notify).toHaveBeenCalledWith(`Plano salvo em: ${plans[0].path}`, "info");
		expect(h.eventsOfType("entry_appended").at(-1)?.entry).toMatchObject({
			type: "custom",
			customType: "ciel-plan",
			data: { path: plans[0].path, messageId: expect.any(String) },
		});
		h.setResponses([fauxAssistantMessage("Quer mais detalhes?")]);
		await h.session.prompt("dúvida");
		expect(h.session.getCurrentPlanText()).toBe(plan);
		h.sessionManager.appendCompaction("resumo", null, 10);
		const file = h.sessionManager.getSessionFile()!;
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(file) });
		await h.session.prompt("/plano");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe(plan);
		await h.session.navigateTree(before);
		expect(h.session.getCurrentPlanText()).toBeUndefined();
	});

	it("keeps revisions, reuses identical plans and only exports on request", async () => {
		await start();
		const revision = plan.replace("Validar.", "Revisar.");
		for (const text of [plan, plan, revision]) {
			h.setResponses([fauxAssistantMessage(text)]);
			await h.session.prompt("planeje");
		}
		expect(listPlans(h.tempDir)).toHaveLength(2);
		expect(existsSync(join(h.tempDir, "plan"))).toBe(false);
		await h.session.prompt("/plano exportar entrega");
		expect(readFileSync(join(h.tempDir, "plan", "entrega.md"), "utf8")).toBe(`${revision}\n`);
	});

	it.each(["aborted", "length", "error"] as const)("skips %s replies", async (stopReason) => {
		await start();
		h.setResponses([fauxAssistantMessage(plan, { stopReason })]);
		await h.session.prompt("planeje");
		expect(existsSync(getPlansDir(h.tempDir))).toBe(false);
	});

	it("skips conversations and replies outside Plan", async () => {
		await start();
		for (const mode of ["plan", "ask", "build"]) {
			await h.session.prompt(`/ciel modo ${mode}`);
			h.setResponses([fauxAssistantMessage(mode === "plan" ? "# Objetivo\nPrecisa de ajuda?" : plan)]);
			await h.session.prompt("continue");
		}
		expect(existsSync(getPlansDir(h.tempDir))).toBe(false);
	});

	it("keeps in-memory sessions off disk", async () => {
		await start(false);
		h.setResponses([fauxAssistantMessage(plan)]);
		await h.session.prompt("planeje");
		expect(existsSync(getPlansDir(h.tempDir))).toBe(false);
		expect(h.session.getCurrentPlanText()).toBe(plan);
	});

	it("reports a library failure without losing the reply or recording a false success", async () => {
		await start();
		const dir = getPlansDir(h.tempDir);
		mkdirSync(dirname(dir), { recursive: true });
		writeFileSync(dir, "blocked");
		h.setResponses([fauxAssistantMessage(plan)]);
		await h.session.prompt("planeje");
		expect(h.session.getLastAssistantText()).toBe(plan);
		expect(h.eventsOfType("ciel_plan_error")[0].text).toContain("/plano salvar");
		expect(h.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === "ciel-plan")).toBe(false);
	});
});
