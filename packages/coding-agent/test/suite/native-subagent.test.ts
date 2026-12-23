import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemMessage,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR } from "../../src/config.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import type { AgentSession } from "../../src/core/session/agent-session.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createHarness, createTestUiContext, getMessageText, type Harness } from "./harness.ts";

let h: Harness;
let parent: AgentSession;
beforeEach(async () => {
	h = await createHarness({ settings: { cacheWarming: "off", retry: { enabled: false } } });
	const agentDir = join(h.tempDir, "profile");
	vi.stubEnv(ENV_AGENT_DIR, agentDir);
	vi.stubEnv("HOME", h.tempDir);
	vi.stubEnv("CIEL_OFFLINE", "1");
	vi.stubEnv("CIEL_PERMISSION_GATE", "1");
	vi.stubEnv("CIEL_PROTECTED_PATHS", "1");
	({ session: parent } = await createAgentSession({
		model: h.getModel(),
		modelRuntime: h.session.modelRuntime,
		cwd: h.tempDir,
		agentDir,
		tools: ["subagent", "read", "edit", "write", "bash"],
		resourceLoader: h.session.resourceLoader,
		settingsManager: h.settingsManager,
		sessionManager: SessionManager.inMemory(h.tempDir),
	}));
});
afterEach(() => {
	parent?.dispose();
	h.cleanup();
});
function call(name: string, args: Parameters<typeof fauxToolCall>[1]) {
	return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}
function result() {
	return getMessageText(parent.messages.findLast((m) => m.role === "toolResult"));
}
const done = fauxAssistantMessage("done");

it("keeps the parent loadout through delegation and the final answer", async () => {
	const modes: string[] = [];
	h.setResponses([
		call("subagent", { agent: "worker", task: "review" }),
		async () => {
			await parent.prompt("/plan");
			modes.push(parent.cielMode);
			return fauxAssistantMessage("worker done");
		},
		(ctx) => {
			modes.push(parent.cielMode);
			expect(getCurrentTools(ctx.messages).map((tool) => tool.name)).toContain("write");
			return done;
		},
	]);
	await parent.prompt("delegate");
	expect(modes).toEqual(["build", "build"]);
	expect(parent.cielMode).toBe("plan");
	expect(parent.getCallableToolNames()).not.toContain("write");
});

it("executes a worker with the parent's active tools in its own directory and enforces protected paths", async () => {
	const dir = join(h.tempDir, "job");
	mkdirSync(dir);
	const tools: string[] = [];
	let denied = "";
	h.setResponses([
		call("subagent", { agent: "worker", task: "work", cwd: "job" }),
		(ctx) => {
			tools.push(...getCurrentTools(ctx.messages).map((t) => t.name));
			return call("write", { path: "ok.txt", content: "ok" });
		},
		call("write", { path: ".env", content: "blocked" }),
		(ctx) => {
			denied = getMessageText(ctx.messages.findLast((message) => message.role === "toolResult"));
			return fauxAssistantMessage("worker finished");
		},
		done,
	]);
	await parent.prompt("run");
	expect(result()).toContain("worker finished");
	const policy = getCurrentSystemMessage(parent.messages)?.sections?.ciel;
	expect(policy).toContain("Recursive removal");
	expect(policy).toContain("Protected paths");
	expect(tools.sort()).toEqual(["bash", "edit", "read", "write"]);
	expect(readFileSync(join(dir, "ok.txt"), "utf8")).toBe("ok");
	expect(denied).toContain("Protected path");
	expect(existsSync(join(dir, ".env"))).toBe(false);
});

it("applies one real parent approval to nested Bash and preserves its cwd", async () => {
	const dir = join(h.tempDir, "job");
	mkdirSync(dir);
	mkdirSync(join(dir, "empty"));
	const select = vi.fn(async (_title: string) => "approve");
	await parent.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select }) });
	h.setResponses([
		call("subagent", { agent: "worker", task: "clean", cwd: "job" }),
		call("bash", { command: "rm -r empty" }),
		fauxAssistantMessage("cleaned"),
		done,
	]);
	await parent.prompt("clean");
	expect(select).toHaveBeenCalledOnce();
	expect(select.mock.calls[0][0]).toContain(dir);
	expect(existsSync(join(dir, "empty"))).toBe(false);
});

it("blocks gated commands without UI and honors refusal", async () => {
	mkdirSync(join(h.tempDir, "empty"));
	const rm = call("bash", { command: "rm -r empty" });
	h.setResponses([rm, done]);
	await parent.prompt("remove");
	expect(result()).toContain("interactive approval");
	await parent.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select: async () => "refuse" }) });
	h.setResponses([rm, done]);
	await parent.prompt("remove");
	expect(result()).toContain("denied");
	expect(existsSync(join(h.tempDir, "empty"))).toBe(true);
});

it("expands workflows, isolates the chain and passes literal answers to the planner", async () => {
	const input: string[] = [];
	let prompt = "";
	let roles = "";
	const child = (ctx: TranscriptContext) => {
		input.push(...ctx.messages.filter((m) => m.role === "user").map(getMessageText));
		roles += Object.values(getCurrentSystemMessage(ctx.messages)?.sections ?? {}).join("\n");
		return fauxAssistantMessage(input.length === 1 ? "$& evidence" : "plan");
	};
	h.setResponses([
		(ctx) => {
			prompt = getMessageText(ctx.messages.at(-1));
			return call("subagent", {
				chain: [
					{ agent: "scout", task: "look" },
					{ agent: "planner", task: "plan {previous}" },
				],
			});
		},
		child,
		child,
		done,
	]);
	await parent.prompt("/scout-and-plan demo");
	expect(prompt).toContain("scout");
	expect(prompt).toContain("demo");
	expect(prompt).not.toContain("/scout-and-plan");
	expect(input).toEqual(["look", "plan $& evidence"]);
	expect(roles).toContain("You are a scout");
	expect(roles).toContain("planning specialist");
	expect(JSON.parse(result())).toMatchObject([
		{ status: "ok", answer: "$& evidence" },
		{ status: "ok", answer: "plan" },
	]);
});

it("aborts active workers and leaves queued tasks unstarted", async () => {
	const started = Promise.withResolvers<void>();
	let running = 0;
	const respond = async (_ctx: TranscriptContext, options?: { signal?: AbortSignal }) => {
		if (++running === 4) started.resolve();
		await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
		return fauxAssistantMessage("interrupted");
	};
	const tasks = Array.from({ length: 5 }, () => ({ agent: "worker", task: "wait" }));
	h.setResponses([call("subagent", { tasks }), respond, respond, respond, respond, done]);
	const run = parent.prompt("start");
	await started.promise;
	await parent.abort();
	await run;
	expect(running).toBe(4);
	expect(h.getPendingResponseCount()).toBe(1);
	expect(parent.messages.findLast((m) => m.role === "toolResult")).toMatchObject({
		details: { tasks: tasks.map(() => ({ status: "cancelled" })) },
	});
});

it("stops failed chains and preserves independent results in request order", async () => {
	const steps = [
		{ agent: "missing", task: "bad" },
		{ agent: "reviewer", task: "review" },
	];
	h.setResponses([call("subagent", { chain: steps }), done]);
	await parent.prompt("chain");
	expect(JSON.parse(result())).toMatchObject([{ status: "error" }, { status: "cancelled" }]);
	h.setResponses([call("subagent", { tasks: steps }), fauxAssistantMessage("reviewed"), done]);
	await parent.prompt("parallel");
	expect(JSON.parse(result())).toMatchObject([{ status: "error" }, { status: "ok", answer: "reviewed" }]);
});

it("runs four concurrent specialists and keeps all eight answers ordered", async () => {
	const tasks = Array.from({ length: 8 }, (_, i) => ({ agent: "worker", task: `task ${i}` }));
	const started = Promise.withResolvers<void>();
	let count = 0;
	let peak = 0;
	const respond = async (ctx: TranscriptContext) => {
		count++;
		peak = Math.max(peak, count);
		if (count === 4) started.resolve();
		await started.promise;
		count--;
		return fauxAssistantMessage(getMessageText(ctx.messages.findLast((m) => m.role === "user")));
	};
	h.setResponses([call("subagent", { tasks }), ...tasks.map(() => respond), done]);
	await parent.prompt("run batch");
	expect(peak).toBe(4);
	expect(JSON.parse(result())).toMatchObject(tasks.map((job) => ({ status: "ok", answer: job.task })));
});

it("loads user profiles and confirms project overrides before dispatch", async () => {
	for (const folder of ["profile", CONFIG_DIR_NAME]) {
		const dir = join(h.tempDir, folder, "agents");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "local.md"),
			`---\nname: local\ndescription: test\ntools: [read]\n---\nProfile ${folder}`,
		);
	}
	h.settingsManager.setProjectTrusted(false);
	const confirm = vi.fn(async () => true);
	await parent.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ confirm }) });
	const prompts: string[] = [];
	const child = (ctx: TranscriptContext) => {
		prompts.push(Object.values(getCurrentSystemMessage(ctx.messages)?.sections ?? {}).join("\n"));
		return fauxAssistantMessage(
			getCurrentTools(ctx.messages)
				.map((t) => t.name)
				.join(","),
		);
	};
	for (const agentScope of ["user", "both"]) {
		h.setResponses([call("subagent", { agent: "local", task: "review", agentScope }), child, done]);
		await parent.prompt("review");
		expect(JSON.parse(result())).toMatchObject([{ answer: "read" }]);
	}
	expect(prompts[0]).toContain("Profile profile");
	expect(prompts[1]).toContain(`Profile ${CONFIG_DIR_NAME}`);
	expect(confirm).toHaveBeenCalledOnce();
});

it("records each child's last five tool calls with a summary, its usage and its failure", async () => {
	const long = `echo ${"x".repeat(100)}`;
	const reads = ["b.txt", "c.txt", "d.txt", "e.txt"].map((path) => call("read", { path }));
	h.setResponses([
		call("subagent", {
			chain: [
				{ agent: "worker", task: "explore" },
				{ agent: "worker", task: "break" },
			],
		}),
		call("read", { path: "a.txt" }),
		call("bash", { command: long }),
		...reads,
		fauxAssistantMessage("explored"),
		fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider exploded" }),
		done,
	]);
	await parent.prompt("run");
	const { tasks } = parent.messages.findLast((m) => m.role === "toolResult")?.details as {
		tasks: Array<{
			status: string;
			calls: number;
			tokens: number;
			toolCalls: Array<{ name: string; summary: string }>;
			usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
			error?: string;
		}>;
	};
	for (const row of JSON.parse(result()))
		expect(Object.keys(row).sort()).toEqual(
			["agent", "answer", "calls", "cost", "durationMs", "model", "status", "tokens", "tools", "turns"].filter(
				(key) => key !== "model" || key in row,
			),
		);
	expect(JSON.parse(result()).map((row: { tools: string[] }) => row.tools)).toEqual([
		["read", "bash", "read", "read", "read", "read"],
		[],
	]);
	const explorer = tasks.find((t) => t.status === "ok");
	const failed = tasks.find((t) => t.status === "error");
	expect(explorer?.calls).toBe(6);
	expect(explorer?.toolCalls.map((c) => c.name)).toEqual(["bash", "read", "read", "read", "read"]);
	expect(explorer?.toolCalls.map((c) => c.summary).slice(1)).toEqual(["b.txt", "c.txt", "d.txt", "e.txt"]);
	expect(explorer?.toolCalls[0].summary).toBe(`${long.slice(0, 59)}…`);
	const usage = explorer?.usage;
	expect(usage && usage.input + usage.output + usage.cacheRead + usage.cacheWrite).toBe(explorer?.tokens);
	expect(usage?.output).toBeGreaterThan(0);
	expect(failed).toMatchObject({ error: "provider exploded", toolCalls: [] });
});
