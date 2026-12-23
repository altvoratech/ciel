// Run the SDK parent and its children through the same locally scripted provider.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import type { AgentSession } from "../../src/core/session/agent-session.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

describe("Ciel delegated investigations", () => {
	let h: Harness;
	let parent: AgentSession;
	beforeEach(async () => {
		h = await createHarness({
			models: [{ id: "primary" }, { id: "reader" }, { id: "unscoped" }],
			settings: { cacheWarming: "off", retry: { enabled: false } },
		});
		vi.stubEnv(ENV_AGENT_DIR, join(h.tempDir, "profile"));
		vi.stubEnv("HOME", h.tempDir);
		vi.stubEnv("CIEL_OFFLINE", "1");
		({ session: parent } = await createAgentSession({
			model: h.getModel(),
			scopedModels: [{ model: h.getModel("reader")!, thinkingLevel: "off" }],
			modelRuntime: h.session.modelRuntime,
			cwd: h.tempDir,
			agentDir: join(h.tempDir, "profile"),
			tools: ["ciel_delegate", "read", "write", "ls"],
			excludeTools: ["ls"],
			resourceLoader: h.session.resourceLoader,
			settingsManager: h.settingsManager,
			sessionManager: SessionManager.inMemory(h.tempDir),
		}));
	});
	afterEach(() => {
		parent?.dispose();
		h.cleanup();
	});

	function delegate(tasks: Parameters<typeof fauxToolCall>[1][]) {
		return fauxAssistantMessage(fauxToolCall("ciel_delegate", { tasks }), { stopReason: "toolUse" });
	}

	function result() {
		const message = parent.messages.findLast((m) => m.role === "toolResult");
		if (!message) throw new Error("Expected a delegate result");
		return message;
	}

	it("isolates concurrent transcripts, directories and allowlists and preserves a sibling on failure", async () => {
		const inputs: string[][] = [];
		const ids = new Set<string>();
		const started = Promise.withResolvers<void>();
		const first = async (ctx: TranscriptContext, options?: { sessionId?: string }) => {
			inputs.push(ctx.messages.filter((m) => m.role === "user").map(getMessageText));
			ids.add(options?.sessionId ?? "");
			if (ids.size === 2) started.resolve();
			await started.promise;
			return fauxAssistantMessage(fauxToolCall("read", { path: "note" }), { stopReason: "toolUse" });
		};
		const active: string[][] = [];
		const answer = (ctx: TranscriptContext) => {
			if (ctx.messages.some((m) => m.role === "user" && getMessageText(m) === "gamma")) {
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "failed" });
			}
			active.push(getCurrentTools(ctx.messages).map((t) => t.name));
			return fauxAssistantMessage(getMessageText(ctx.messages.at(-1)));
		};
		for (const dir of ["one", "two"]) {
			mkdirSync(join(h.tempDir, dir));
			writeFileSync(join(h.tempDir, dir, "note"), `from ${dir}`);
		}
		h.setResponses([
			delegate([{ prompt: "alpha", cwd: "one" }, { prompt: "beta", cwd: "two" }, { prompt: "gamma" }]),
			first,
			first,
			answer,
			answer,
			answer,
			fauxAssistantMessage("parent done"),
		]);
		await parent.prompt("private parent context");
		expect(inputs).toEqual(expect.arrayContaining([["alpha"], ["beta"]]));
		expect(inputs).toHaveLength(2);
		expect(ids.has(parent.sessionId)).toBe(false);
		expect(active).toEqual([["read"], ["read"]]);
		expect(result().isError).toBe(false);
		expect(result().usage?.totalTokens).toBeGreaterThan(0);
		expect(JSON.parse(getMessageText(result()))).toMatchObject([
			{ status: "ok", answer: "from one", turns: 2 },
			{ status: "ok", answer: "from two", turns: 2 },
			{ status: "error" },
		]);
		// The display data (tool calls, usage, error) stays in details and out of the model's payload.
		for (const row of JSON.parse(getMessageText(result())))
			expect(Object.keys(row).sort()).toEqual(["answer", "calls", "durationMs", "status", "tokens", "turns"]);
		expect(result().details).toMatchObject({
			tasks: [{ toolCalls: [{ name: "read", summary: "note" }] }, {}, { error: "Child model failed" }],
		});
		expect(parent.messages.filter((m) => m.role === "toolResult")).toHaveLength(1);
		expect(parent.getLastAssistantText()).toBe("parent done");
	});

	it("uses only scoped alternatives without changing the parent model or enabling readers", async () => {
		const provider = h.getModel().provider;
		h.setResponses([
			delegate([
				{ prompt: "use reader", model: `${provider}/reader`, tools: [] },
				{ prompt: "try another", model: `${provider}/unscoped` },
			]),
			(ctx, _options, _state, model) => fauxAssistantMessage(`${model.id}: ${getCurrentTools(ctx.messages).length}`),
			(_ctx, _options, _state, model) => fauxAssistantMessage(model.id),
		]);
		await parent.prompt("investigate");
		expect(JSON.parse(getMessageText(result()))).toMatchObject([
			{ status: "ok", answer: "reader: 0" },
			{ status: "error", answer: "Model outside parent scope" },
		]);
		expect(parent.getLastAssistantText()).toBe("primary");
	});

	it("blocks directory and symlink escapes, excluded readers and recursive delegation", async () => {
		mkdirSync(join(h.tempDir, "sub"));
		writeFileSync(join(h.tempDir, "outside"), "not for child");
		symlinkSync("../outside", join(h.tempDir, "sub", "link"));
		h.setResponses([
			delegate([
				{ prompt: "escape", cwd: ".." },
				{ prompt: "excluded", tools: ["ls"] },
				{ prompt: "check", cwd: "sub" },
			]),
			fauxAssistantMessage(
				[fauxToolCall("read", { path: "link" }), fauxToolCall("ciel_delegate", { tasks: [{ prompt: "nested" }] })],
				{ stopReason: "toolUse" },
			),
			(ctx) =>
				fauxAssistantMessage(
					ctx.messages
						.filter((m) => m.role === "toolResult")
						.map(getMessageText)
						.join("; "),
				),
			fauxAssistantMessage("done"),
		]);
		await parent.prompt("check");
		const text = getMessageText(result());
		expect(text).toContain("Invalid task directory");
		expect(text).toContain("Reader unavailable");
		expect(text).toContain("Outside task directory");
		expect(text).toContain("ciel_delegate");
		expect(text).not.toContain("not for child");
	});

	it("rejects a full queue before starting children and blocks delegation in Plan", async () => {
		h.setResponses([delegate(Array.from({ length: 7 }, () => ({ prompt: "extra" }))), fauxAssistantMessage("done")]);
		await parent.prompt("overflow");
		expect(result().isError).toBe(true);
		expect(parent.getLastAssistantText()).toBe("done");
		await parent.prompt("/ciel modo plan");
		let declared: string[] = [];
		h.setResponses([
			(ctx) => {
				declared = getCurrentTools(ctx.messages).map((t) => t.name);
				return delegate([{ prompt: "hidden" }]);
			},
			fauxAssistantMessage("done"),
		]);
		await parent.prompt("plan");
		expect(result().isError).toBe(true);
		expect(declared).toEqual(["read"]);
	});

	it("limits output per request and stops the child at its turn budget", async () => {
		let limit: number | undefined;
		h.setResponses([
			delegate([{ prompt: "small", maxTurns: 1, maxOutputTokens: 100 }]),
			(_ctx, opts) => {
				limit = opts?.maxTokens;
				return fauxAssistantMessage(fauxToolCall("read", { path: "missing" }), { stopReason: "toolUse" });
			},
			fauxAssistantMessage("done"),
		]);
		await parent.prompt("budget");
		expect(limit).toBe(100);
		expect(result().details).toMatchObject({ tasks: [{ status: "budget", turns: 1 }] });
		expect(result().isError).toBe(false);
		expect(parent.getLastAssistantText()).toBe("done");
	});

	it("checks child calls in the parent under the delegate call id", async () => {
		writeFileSync(join(h.tempDir, "note"), "seen");
		const check = vi.spyOn(parent, "beforeNestedToolCall");
		h.setResponses([
			delegate([{ prompt: "look" }]),
			fauxAssistantMessage(fauxToolCall("read", { path: "note" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("seen"),
			fauxAssistantMessage("done"),
		]);
		await parent.prompt("nested");
		const delegateCall = parent.messages
			.flatMap((m) => (m.role === "assistant" ? m.content : []))
			.find((c) => c.type === "toolCall" && c.name === "ciel_delegate");
		if (delegateCall?.type !== "toolCall") throw new Error("Expected the delegate call");
		expect(check).toHaveBeenCalledTimes(1);
		expect(check.mock.calls[0][0].toolCall.name).toBe("read");
		expect(check.mock.calls[0][2]).toBe(delegateCall.id);
	});

	it("propagates a per-task deadline and returns control to the parent", async () => {
		h.setResponses([
			delegate([{ prompt: "slow", timeoutSeconds: 1 }]),
			async (_ctx, options) => {
				await new Promise<void>((resolve) =>
					options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
				);
				return fauxAssistantMessage("late");
			},
			fauxAssistantMessage("done"),
		]);
		await parent.prompt("timeout");
		expect(result().details).toMatchObject({ tasks: [{ status: "timeout" }] });
		expect(parent.getLastAssistantText()).toBe("done");
	});

	it("aborts both active children without sending the queued task", async () => {
		const started = Promise.withResolvers<void>();
		let cancelled = 0;
		let running = 0;
		const hold = async (_ctx: TranscriptContext, options?: { signal?: AbortSignal }) => {
			if (++running === 2) started.resolve();
			await new Promise<void>((resolve) =>
				options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
			);
			cancelled++;
			return fauxAssistantMessage("interrupted");
		};
		h.setResponses([
			delegate([{ prompt: "one" }, { prompt: "two" }, { prompt: "queued" }]),
			hold,
			hold,
			fauxAssistantMessage("unused"),
		]);
		const run = parent.prompt("start");
		await started.promise;
		await parent.abort();
		await run;
		expect(cancelled).toBe(2);
		expect(h.getPendingResponseCount()).toBe(1);
		expect(result().details).toMatchObject({
			tasks: [{ status: "cancelled" }, { status: "cancelled" }, { status: "cancelled", turns: 0, calls: 0 }],
		});
		expect(parent.isIdle).toBe(true);
	});

	it("aborts active children when the parent session is disposed mid-batch", async () => {
		const started = Promise.withResolvers<void>();
		let cancelled = 0;
		let running = 0;
		const hold = async (_ctx: TranscriptContext, options?: { signal?: AbortSignal }) => {
			if (++running === 2) started.resolve();
			await new Promise<void>((resolve) =>
				options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
			);
			cancelled++;
			return fauxAssistantMessage("interrupted");
		};
		h.setResponses([delegate([{ prompt: "one" }, { prompt: "two" }]), hold, hold, fauxAssistantMessage("unused")]);
		const run = parent.prompt("start").catch(() => {});
		await started.promise;
		parent.dispose();
		await run;
		expect(cancelled).toBe(2);
	});
});
