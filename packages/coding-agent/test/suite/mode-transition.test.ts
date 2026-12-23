import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import { Executor } from "../../src/core/execution/executor.ts";
import { modeEntry } from "../../src/core/session/modes/ciel-mode.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { createHarness, createTestUiContext, getUserTexts, type Harness } from "./harness.ts";

let h: Harness;
it("persists only applied modes and restores the selected ancestor after a cold resume", async () => {
	const home = mkdtempSync(join(tmpdir(), "ciel-mode-resume-"));
	try {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager });
		await h.session.prompt("/ask");
		const anchor = manager.getLeafId()!;
		const ready = Promise.withResolvers<void>(),
			done = Promise.withResolvers<void>();
		h.setResponses([
			async () => {
				ready.resolve();
				await done.promise;
				return fauxAssistantMessage("ok");
			},
		]);
		const run = h.session.prompt("first");
		await ready.promise;
		try {
			await h.session.prompt("/build");
			await h.session.prompt("/plan");
			expect(
				SessionManager.open(manager.getSessionFile()!)
					.getBranch()
					.filter((e) => e.type === "custom" && e.customType === modeEntry),
			).toHaveLength(1);
		} finally {
			done.resolve();
			await run;
		}
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		expect(h.session.cielMode).toBe("plan");
		expect(
			h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === modeEntry),
		).toHaveLength(2);
		await h.session.navigateTree(anchor);
		expect(h.session.cielMode).toBe("ask");
		expect(h.session.pendingCielMode).toBeUndefined();
	} finally {
		await h.session.flushRunTrace();
		rmSync(home, { recursive: true, force: true });
	}
});
it.each([true, false])("only carries a mode through a cancelled branch summary (cancel=%s)", async (cancel) => {
	h = await createHarness({
		extensionFactories: [
			(pi) => {
				pi.on("session_before_tree", async () => {
					await h.session.prompt("/ask");
					return cancel ? { cancel: true } : { summary: { summary: "new branch" } };
				});
			},
		],
	});
	const anchor = h.sessionManager.appendCustomEntry("anchor");
	await h.session.prompt("/plan");
	await h.session.navigateTree(anchor, { summarize: true });
	expect(h.session.cielMode).toBe(cancel ? "ask" : "build");
	expect(h.session.pendingCielMode).toBeUndefined();
});
it("drains manual compaction before compaction_end and catches both editor actions", async () => {
	h = await createHarness({
		settings: { compaction: { keepRecentTokens: 1 } },
		extensionFactories: [
			(pi) => {
				pi.on("session_before_compact", async ({ preparation }) => {
					const ui = editor();
					await ui.defaultEditor.onSubmit("/instructions off");
					await ui.handleFollowUp();
					expect(ui.showError).toHaveBeenCalledTimes(2);
					await ui.defaultEditor.onSubmit("/ask");
					expect(h.session.pendingCielMode).toBe("ask");
					return {
						compaction: {
							summary: "short",
							firstKeptEntryId: preparation.firstKeptEntryId,
							tokensBefore: preparation.tokensBefore,
						},
					};
				});
			},
		],
	});
	h.setResponses([fauxAssistantMessage("long text ".repeat(200))]);
	await h.session.prompt("begin");
	let mode: string | undefined;
	h.session.subscribe((e) => {
		if (e.type === "compaction_end") mode = h.session.cielMode;
	});
	await h.session.compact();
	expect(mode).toBe("ask");
});
it.each([true, false])("drains input preflight (handled=%s)", async (handled) => {
	const seen: string[] = [];
	h = await createHarness({
		extensionFactories: [
			(pi) => {
				pi.on("input", async () => {
					await h.session.prompt("/plan");
					seen.push(h.session.cielMode);
					if (handled) return { action: "handled" };
				});
			},
		],
	});
	h.setResponses([
		() => {
			seen.push(h.session.cielMode);
			return fauxAssistantMessage("done");
		},
	]);
	await h.session.prompt("begin");
	expect(seen).toEqual(handled ? ["build"] : ["build", "build"]);
	expect(h.session.cielMode).toBe("plan");
});
it("waits for concurrent bash commands and applies the last choice", async () => {
	h = await createHarness();
	const done = Promise.withResolvers<void>();
	const command = h.session.executeBash("printf ok", undefined, {
		operations: {
			exec: async () => {
				await done.promise;
				return { exitCode: 0 };
			},
		},
	});
	await h.session.prompt("/plan");
	await h.session.executeBash("printf ok", undefined, { operations: { exec: async () => ({ exitCode: 0 }) } });
	await h.session.prompt("/ask");
	expect(h.session.cielMode).toBe("build");
	done.resolve();
	await command;
	expect(h.session.cielMode).toBe("ask");
});
it("drains a cancelled inventory", async () => {
	h = await createHarness();
	h.settingsManager.setProjectTrusted(true);
	const start = Promise.withResolvers<void>();
	const spy = vi
		.spyOn(Executor.prototype, "run")
		.mockImplementationOnce(async (_argv, _cwd, _env, _output, signal) => {
			start.resolve();
			await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
			return 0;
		});
	try {
		const report = h.session.prompt("/changes");
		await start.promise;
		await h.session.prompt("/plan");
		expect(h.session.cielMode).toBe("build");
		await h.session.abort();
		await report;
		expect(h.session.cielMode).toBe("plan");
	} finally {
		spy.mockRestore();
	}
});
it("drains reload without losing the user's exclusions", async () => {
	h = await createHarness({ initialActiveToolNames: ["read", "ls"] });
	await h.session.bindExtensions({});
	await h.session.reload({
		beforeSessionStart: async () => {
			await h.session.prompt("/plan");
			expect(h.session.pendingCielMode).toBe("plan");
		},
	});
	expect(h.session.cielMode).toBe("plan");
	await h.session.prompt("/build");
	expect(h.session.getActiveToolNames()).not.toContain("write");
	expect(h.session.getActiveToolNames()).toContain("ls");
});
it("defers the next prompt from a settled observer until after application", async () => {
	h = await createHarness();
	let first = true;
	h.session.subscribe((event) => {
		if (event.type === "agent_settled" && first) {
			first = false;
			void h.session.prompt("next");
		}
	});
	const seen: string[] = [];
	h.setResponses([
		async () => {
			await h.session.prompt("/ask");
			await h.session.followUp("continue");
			return fauxAssistantMessage("one");
		},
		() => {
			seen.push(h.session.cielMode);
			return fauxAssistantMessage("two");
		},
		() => {
			seen.push(h.session.cielMode);
			return fauxAssistantMessage("three");
		},
	]);
	await h.session.prompt("start");
	expect(seen).toEqual(["build", "ask"]);
});
it("does not execute a proposed plan when Build was scheduled", async () => {
	h = await createHarness();
	const select = vi.fn(async () => "Execute");
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
	await h.session.prompt("/plan");
	h.setResponses([
		async () => {
			await h.session.prompt("/build");
			return fauxAssistantMessage("Plano:\n1. Conferir o código\n2. Rodar testes");
		},
	]);
	await h.session.prompt("propose");
	expect(select).not.toHaveBeenCalled();
	expect(h.session.cielMode).toBe("build");
	expect(getUserTexts(h)).toEqual(["propose"]);
	expect(h.eventsOfType("agent_start")).toHaveLength(1);
});
it("keeps read-only mode on deferred persistence failure and reports it once", async () => {
	h = await createHarness();
	await h.session.prompt("/ask");
	h.setResponses([
		async () => {
			await h.session.prompt("/build");
			return fauxAssistantMessage("ok");
		},
	]);
	h.session.subscribe((e) => {
		if (e.type === "agent_end")
			vi.spyOn(h.sessionManager, "appendCustomEntry").mockImplementationOnce(() => {
				throw new Error("disk full");
			});
	});
	await h.session.prompt("run");
	expect(h.session.cielMode).toBe("ask");
	expect(h.session.pendingCielMode).toBeUndefined();
	expect(h.session.getCallableToolNames()).not.toContain("write");
	expect(h.eventsOfType("ciel_status").filter((e) => e.text.includes("disk full"))).toHaveLength(1);
	expect(h.eventsOfType("agent_settled")).toHaveLength(1);
});
it("holds the mode across an agent_before_settle continuation", async () => {
	let continued = false;
	h = await createHarness({
		extensionFactories: [
			(pi) => {
				pi.on("agent_before_settle", async () => {
					if (continued) return;
					continued = true;
					await h.session.prompt("/plan");
					return {
						entries: [{ type: "custom_message", customType: "continue-test", content: "again", display: false }],
						continue: true,
					};
				});
			},
		],
	});
	const seen: string[] = [];
	h.setResponses([
		fauxAssistantMessage("one"),
		() => {
			seen.push(h.session.cielMode);
			return fauxAssistantMessage("two");
		},
	]);
	await h.session.prompt("start");
	expect(seen).toEqual(["build"]);
	expect(h.session.cielMode).toBe("plan");
	expect(h.eventsOfType("agent_settled")).toHaveLength(1);
});
it("applies on final provider failure", async () => {
	h = await createHarness({ settings: { retry: { enabled: false } } });
	h.setResponses([
		async () => {
			await h.session.prompt("/ask");
			return fauxAssistantMessage("", { stopReason: "error", errorMessage: "fatal" });
		},
	]);
	await h.session.prompt("begin");
	expect(h.session.cielMode).toBe("ask");
});

function editor() {
	const ui = Object.assign(Object.create(InteractiveMode.prototype), {
		runtimeHost: { session: h.session, services: { agentDir: h.tempDir } },
		defaultEditor: {},
		editor: { setText: vi.fn(), getText: () => "/instructions off" },
		showError: vi.fn(),
		updatePendingMessagesDisplay: vi.fn(),
		ui: { requestRender: vi.fn() },
	}) as {
		setupEditorSubmitHandler(): void;
		defaultEditor: { onSubmit(text: string): Promise<void> };
		handleFollowUp(): Promise<void>;
		showError: ReturnType<typeof vi.fn>;
	};
	ui.setupEditorSubmitHandler();
	return ui;
}

it("manages saved plans in the editor without treating /plan as a plan action", async () => {
	h = await createHarness();
	const ui = Object.assign(editor(), {
		showExtensionSelector: vi.fn(async (_title: string, labels: string[]) => labels[0]),
		showPlanDocument: vi.fn(),
		showStatus: vi.fn(),
		showExtensionConfirm: vi.fn(async () => false),
	});
	const plan = "# Plano local\n\n## Fase 1\n\n1. Conferir o código.";
	h.setResponses([fauxAssistantMessage(plan), fauxAssistantMessage("Revisado")]);
	await h.session.prompt("proposta");
	await ui.defaultEditor.onSubmit("/plans save teste");
	await ui.defaultEditor.onSubmit("/plans");
	expect(ui.showExtensionSelector).toHaveBeenCalledOnce();
	expect(ui.showPlanDocument).toHaveBeenCalledWith(`${plan}\n`, "Plano local");
	await ui.defaultEditor.onSubmit("/plans open teste");
	expect(ui.showPlanDocument).toHaveBeenCalledTimes(2);
	await ui.defaultEditor.onSubmit("/plans execute");
	expect(ui.showExtensionConfirm).toHaveBeenCalledOnce();
	expect(getUserTexts(h)).toEqual(["proposta"]);
	expect(h.session.cielMode).toBe("build");
	await ui.defaultEditor.onSubmit("/plans revise mantenha os testes");
	expect(ui.showError).not.toHaveBeenCalled();
	expect(h.session.cielMode).toBe("plan");
	expect(getUserTexts(h).at(-1)).toContain("mantenha os testes");
	await ui.defaultEditor.onSubmit("/plans status extra");
	expect(ui.showError).toHaveBeenCalledWith(expect.stringContaining("Usage: /plans"));
});

it("handles rejected Enter and Alt+Enter during streaming without interrupting the provider", async () => {
	h = await createHarness();
	const ui = editor();
	const ready = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	h.setResponses([
		async () => {
			ready.resolve();
			await finish.promise;
			return fauxAssistantMessage("survived");
		},
	]);
	const run = h.session.prompt("continue");
	await ready.promise;
	try {
		await ui.defaultEditor.onSubmit("/instructions off");
		await ui.handleFollowUp();
		expect(ui.showError).toHaveBeenCalledTimes(2);
		expect(ui.showError).toHaveBeenCalledWith(expect.stringContaining("idle"));
		await ui.defaultEditor.onSubmit("/plans revise");
		expect(ui.showError).toHaveBeenLastCalledWith(expect.stringContaining("idle"));
		expect(h.session.pendingCielMode).toBeUndefined();
		await ui.defaultEditor.onSubmit("/plan");
		expect(h.session.isStreaming).toBe(true);
	} finally {
		finish.resolve();
		await run;
	}
	expect(h.session.cielMode).toBe("plan");
	expect(h.eventsOfType("agent_settled")).toEqual([{ type: "agent_settled", aborted: false }]);
	expect(h.session.getLastAssistantText()).toBe("survived");
	expect(getUserTexts(h)).toEqual(["continue"]);
	expect(h.eventsOfType("agent_start")).toHaveLength(1);
	expect(h.session.pendingMessageCount).toBe(0);
});
afterEach(async () => {
	await h.session.flushRunTrace();
	h.cleanup();
});

for (const [from, to] of [
	["build", "ask"],
	["build", "plan"],
	["ask", "plan"],
	["ask", "build"],
	["plan", "ask"],
	["plan", "build"],
] as const) {
	it(`keeps ${from} through tool rounds and switches to ${to} before settled observers`, async () => {
		const setStatus = vi.fn();
		h = await createHarness({ initialActiveToolNames: ["read", "edit", "write", "bash"] });
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ setStatus }) });
		await h.session.prompt(`/${from}`);
		const tools = h.session.getCallableToolNames();
		const seen: string[] = [];
		h.session.subscribe((e) => {
			if (e.type === "agent_settled") seen.push(h.session.cielMode);
		});
		const ready = Promise.withResolvers<void>(),
			finish = Promise.withResolvers<void>();
		const requests: string[] = [];
		h.setResponses([
			async () => {
				ready.resolve();
				await finish.promise;
				return fauxAssistantMessage(fauxToolCall("read", { path: "missing" }), { stopReason: "toolUse" });
			},
			(ctx) => {
				requests.push(getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-mode"] ?? "");
				return fauxAssistantMessage("done");
			},
			(ctx) => {
				requests.push(getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-mode"] ?? "");
				expect(getCurrentTools(ctx.messages).some((t) => t.name === "write")).toBe(to === "build");
				return fauxAssistantMessage("next");
			},
		]);
		const run = h.session.prompt("first");
		await ready.promise;
		try {
			await h.session.prompt(`/${to}`, { streamingBehavior: "steer" });
			expect(h.session.cielMode).toBe(from);
			expect(h.session.pendingCielMode).toBe(to);
			expect(setStatus.mock.calls.filter(([k]) => k === modeEntry).at(-1)?.[1]).toContain(
				`${from} → ${to} (pending)`,
			);
			expect(h.session.isStreaming).toBe(true);
			expect(h.session.getCallableToolNames()).toEqual(tools);
		} finally {
			finish.resolve();
			await run;
		}
		expect(seen).toEqual([to]);
		expect(setStatus.mock.calls.filter(([k]) => k === modeEntry).at(-1)?.[1]).not.toContain("pending");
		expect(h.session.pendingCielMode).toBeUndefined();
		expect(h.session.getCallableToolNames().includes("write")).toBe(to === "build");
		await h.session.prompt("second");
		expect(requests[0]).toContain(`Current Ciel mode: ${from}.`);
		expect(requests[1]).toContain(`Current Ciel mode: ${to}.`);
		expect(
			h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === modeEntry),
		).toHaveLength(from === "build" ? 1 : 2);
	});
}

it("does not apply during a network retry and settles before the next prompt", async () => {
	h = await createHarness({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 5 } } });
	const seen: string[] = [];
	let request: Promise<void> | undefined;
	h.session.subscribe((e) => {
		if (e.type === "auto_retry_start") request = h.session.prompt("/plan");
		if (e.type === "agent_settled") seen.push(h.session.cielMode);
	});
	h.setResponses([
		fauxAssistantMessage("", { stopReason: "error", errorMessage: "read ECONNRESET" }),
		() => {
			seen.push(h.session.cielMode);
			return fauxAssistantMessage("ok");
		},
	]);
	await h.session.prompt("run");
	await request;
	expect(seen).toEqual(["build", "plan"]);
});
