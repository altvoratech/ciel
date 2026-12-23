import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../src/core/session/agent-session.ts";
import { SessionManager } from "../src/core/session/session-manager.ts";
import type { ReadonlyFooterDataProvider } from "../src/core/terminal/footer-data-provider.ts";
import { FooterComponent, formatContextMeter, formatCwdForFooter } from "../src/modes/interactive/components/footer.ts";
import { LiveRun } from "../src/modes/interactive/live-run.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

type AssistantUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: { total: number };
};

function createSession(options: {
	sessionName: string;
	modelId?: string;
	provider?: string;
	reasoning?: boolean;
	thinkingLevel?: string;
	usage?: AssistantUsage;
	branchUsage?: AssistantUsage;
	compactionUsage?: AssistantUsage;
	toolUsage?: AssistantUsage;
	usingSubscription?: boolean;
	routedModel?: { model: { id: string }; thinkingLevel?: string };
}): AgentSession {
	const usage = options.usage;
	const entries: Array<Record<string, unknown>> = [];

	if (usage !== undefined) {
		entries.push({
			type: "message",
			message: {
				role: "assistant",
				usage,
			},
		});
	}

	if (options.branchUsage !== undefined) {
		entries.push({
			type: "branch_summary",
			usage: options.branchUsage,
		});
	}

	if (options.compactionUsage !== undefined) {
		entries.push({
			type: "compaction",
			usage: options.compactionUsage,
		});
	}

	if (options.toolUsage !== undefined) {
		entries.push({
			type: "message",
			message: {
				role: "toolResult",
				usage: options.toolUsage,
			},
		});
	}

	const session = {
		state: {
			model: {
				id: options.modelId ?? "test-model",
				provider: options.provider ?? "test",
				contextWindow: 200_000,
				reasoning: options.reasoning ?? false,
			},
			thinkingLevel: options.thinkingLevel ?? "off",
		},
		sessionManager: {
			getEntries: () => entries,
			getEntryCount: () => entries.length,
			getSessionId: () => "test-session",
			getLeafId: () => null,
			getSessionName: () => options.sessionName,
			getCwd: () => "/tmp/project",
		},
		getContextUsage: () => ({ contextWindow: 200_000, percent: 12.3 }),
		routedModel: options.routedModel,
		modelRuntime: {
			isUsingSubscription: () => options.usingSubscription ?? false,
		},
	};

	return session as unknown as AgentSession;
}

function createFooterData(providerCount: number): ReadonlyFooterDataProvider {
	const provider = {
		getGitBranch: () => "main",
		getExtensionStatuses: () => new Map<string, string>(),
		getAvailableProviderCount: () => providerCount,
		onBranchChange: (callback: () => void) => {
			void callback;
			return () => {};
		},
	};

	return provider;
}

describe("formatCwdForFooter", () => {
	it("does not abbreviate sibling paths that share the home prefix", () => {
		expect(formatCwdForFooter("/home/user2", "/home/user")).toBe("/home/user2");
	});

	it("abbreviates the home directory and descendants", () => {
		expect(formatCwdForFooter("/home/user", "/home/user")).toBe("~");
		expect(formatCwdForFooter("/home/user/project", "/home/user")).toBe("~/project");
	});
});

describe("FooterComponent width handling", () => {
	beforeAll(() => {
		initTheme(undefined, false);
	});

	it("renders a proportional context gauge", () => {
		expect(stripAnsi(formatContextMeter(50, 10))).toBe("━━━━━─────");
		expect(stripAnsi(formatContextMeter(0, 8))).toBe("────────");
		expect(stripAnsi(formatContextMeter(12, 10))).toBe("━─────────");
	});

	it("follows the running request on the active branch and leaves finished ones to the transcript", () => {
		const manager = SessionManager.inMemory("/tmp/project");
		const session = Object.assign(createSession({ sessionName: "" }), { sessionManager: manager, isIdle: false });
		const provider = createFooterData(1);
		provider.getExtensionStatuses = () =>
			new Map([
				["ciel-modo", "modo: Plan"],
				["other", "connected"],
			]);
		const footer = new FooterComponent(session, provider);
		const user = { role: "user", content: "go", timestamp: Date.now() } as const;
		const result = {
			role: "toolResult" as const,
			toolName: "read",
			content: [],
			isError: false,
			timestamp: Date.now(),
		};
		const reply = fauxAssistantMessage("done");
		reply.usage = { ...reply.usage, cost: { ...reply.usage.cost, total: 0.123 } };
		manager.appendMessage(user);
		manager.appendMessage(reply);
		const root = manager.appendMessage(user);
		manager.appendMessage({ ...result, toolCallId: "a", toolName: "bash" });
		const sibling = manager.appendMessage(reply);
		manager.branch(root);
		manager.appendMessage({ ...result, toolCallId: "b" });
		manager.appendMessage({ ...result, toolCallId: "c", isError: true });
		manager.appendMessage(reply);
		const lines = footer.render(120).map((line) => stripAnsi(line));
		expect(lines[0]).toContain("modo: Plan");
		expect(lines[1]).toContain("$0.369");
		expect(lines[0]).toMatch(/Request: 2 calls · 1 error · \$0.123 · read ×2/);
		expect(lines[2]).toBe("connected");
		const compact = footer.render(55).map((line) => stripAnsi(line));
		expect(compact[0]).toContain("Request: 2 calls · 1 error");
		expect(compact[0]).not.toContain("…");
		expect(compact[1]).toContain("$0.369");
		expect(compact[1]).toContain("━");
		for (const line of footer.render(26)) expect(visibleWidth(line)).toBeLessThanOrEqual(26);
		manager.branch(sibling);
		expect(stripAnsi(footer.render(120)[0])).toMatch(/Request: 1 call .*bash/);
		session.isIdle = true;
		expect(footer.render(120).join("\n")).not.toContain("Request:");
		session.isIdle = false;
		manager.appendMessage(user);
		expect(footer.render(120).join("\n")).not.toContain("Request:");
	});

	it("hands the brand, project and mode to the editor border and keeps the rest on the status rows", () => {
		const provider = createFooterData(1);
		provider.getExtensionStatuses = () => new Map([["ciel-modo", "modo: Plan · instruções: qwen"]]);
		const footer = new FooterComponent(createSession({ sessionName: "" }), provider);
		const title = footer.borderTitle();
		expect(title.left.map((label) => stripAnsi(label))).toEqual([">_ Ciel · project", "project"]);
		expect(title.right.map((label) => stripAnsi(label))).toEqual(["modo: Plan · instruções: qwen", "modo: Plan"]);
		expect(stripAnsi(footer.render(120)[0])).toContain(">_ Ciel");
		footer.setTitleInBorder(true);
		const lines = footer.render(120).map((line) => stripAnsi(line));
		expect(lines[0]).toMatch(/^\/tmp\/project \(main\)/);
		expect(lines[0]).not.toContain("Ciel");
		expect(lines[0]).not.toContain("modo:");
		expect(lines[1]).toContain("ctx 12.3%");
		provider.getExtensionStatuses = () =>
			new Map([["ciel-modo", "modo: Implementação · plano 2/5 · instruções: qwen"]]);
		expect(footer.borderTitle().right.map((label) => stripAnsi(label))).toEqual([
			"modo: Implementação · plano 2/5 · instruções: qwen",
			"modo: Implementação · plano 2/5",
			"modo: Implementação",
		]);
		provider.getExtensionStatuses = () => new Map();
		expect(footer.borderTitle().right).toEqual([]);
	});

	it("keeps live progress, mode and context visible without rescanning history on each frame", () => {
		vi.stubEnv("CIEL_STALL_WARN_MS", "45000");
		vi.useFakeTimers();
		const session = createSession({ sessionName: "한글".repeat(30) });
		const entries = vi.spyOn(session.sessionManager, "getEntries");
		const provider = createFooterData(1);
		provider.getExtensionStatuses = () => new Map([["ciel-modo", "modo: Análise · instruções: qwen"]]);
		const live = new LiveRun();
		const footer = new FooterComponent(session, provider, live);
		const message = fauxAssistantMessage("");
		live.handleEvent({ type: "agent_start" });
		live.handleEvent({ type: "turn_start" });
		live.handleEvent({
			type: "message_update",
			message,
			assistantMessageEvent: { type: "thinking_delta", partial: message, contentIndex: 0, delta: "a".repeat(2200) },
		});
		vi.advanceTimersByTime(28_000);
		for (const width of [140, 60, 36, 24, 12, 4, 1]) {
			const lines = footer.render(width);
			expect(lines).toHaveLength(2);
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			if (width >= 36) {
				expect(stripAnsi(lines[0])).toMatch(/modo: Análise .*Thinking 2.2k · 28s$/);
				expect(stripAnsi(lines[1])).toContain("ctx 12.3%/200k (auto) +~550");
			}
		}
		expect(entries).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it("refreshes a quiet footer without an animated spinner and stops after settling or disposal", () => {
		vi.useFakeTimers();
		const live = new LiveRun();
		const session = createSession({
			sessionName: "",
			modelId: "qwen-3.8-max",
			reasoning: true,
			thinkingLevel: "xhigh",
			usage: { input: 12345, output: 12345, cacheRead: 85000, cacheWrite: 0, cost: { total: 2 } },
		});
		const draw = vi.fn();
		const footer = new FooterComponent(session, createFooterData(1), live, draw);
		live.handleEvent({ type: "agent_start" });
		expect(stripAnsi(footer.render(52)[1])).toMatch(/^ctx .*qwen-3.8-max • xhigh$/);
		vi.advanceTimersByTime(1000);
		expect(draw).toHaveBeenCalledTimes(1);
		footer.render(52);
		vi.advanceTimersByTime(1000);
		expect(draw).toHaveBeenCalledTimes(2);
		footer.render(52);
		live.handleEvent({ type: "agent_settled", aborted: false });
		footer.render(52);
		vi.advanceTimersByTime(1000);
		live.handleEvent({ type: "agent_start" });
		footer.render(52);
		footer.dispose();
		vi.advanceTimersByTime(1000);
		expect(draw).toHaveBeenCalledTimes(2);
		vi.useRealTimers();
	});

	it("shows a notice in the status slot until it expires, below a wait for the user", () => {
		vi.useFakeTimers();
		const live = new LiveRun();
		const draw = vi.fn();
		const footer = new FooterComponent(createSession({ sessionName: "" }), createFooterData(1), live, draw);
		footer.showNotice("Thinking level:\nhigh");
		expect(stripAnsi(footer.render(80)[0])).toMatch(/ Thinking level: high$/);
		live.setBlocked("permission");
		expect(stripAnsi(footer.render(80)[0])).toMatch(/Waiting for approval$/);
		live.setBlocked(undefined);
		vi.advanceTimersByTime(3999);
		expect(draw).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(draw).toHaveBeenCalledOnce();
		expect(stripAnsi(footer.render(80)[0])).toMatch(/Ready$/);
		footer.showNotice("Model: a");
		footer.dispose();
		vi.advanceTimersByTime(4000);
		expect(draw).toHaveBeenCalledOnce();
		vi.useRealTimers();
	});

	it("keeps all lines within width for wide session names", () => {
		const width = 93;
		const session = createSession({ sessionName: "한글".repeat(30) });
		const footer = new FooterComponent(session, createFooterData(1));

		const lines = footer.render(width);
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});

	it("keeps stats line within width for wide model and provider names", () => {
		const width = 60;
		const session = createSession({
			sessionName: "",
			modelId: "模".repeat(30),
			provider: "공급자",
			reasoning: true,
			thinkingLevel: "high",
			usage: {
				input: 12_345,
				output: 6_789,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 1.234 },
			},
		});
		const footer = new FooterComponent(session, createFooterData(2));

		const lines = footer.render(width);
		for (const line of lines) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
	});

	it("shows the physical model a virtual model routed to", () => {
		const session = createSession({
			sessionName: "",
			modelId: "auto",
			reasoning: true,
			thinkingLevel: "high",
			routedModel: { model: { id: "gpt-5.6-luna" }, thinkingLevel: "medium" },
		});
		const footer = new FooterComponent(session, createFooterData(1));

		const statsLine = stripAnsi(footer.render(120)[1]);

		expect(statsLine).toContain("auto \u2022 high \u2192 gpt-5.6-luna \u2022 medium");
	});

	it("includes summary and tool result usage in the total cost", () => {
		const session = createSession({
			sessionName: "",
			usage: {
				input: 100,
				output: 10,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 0.5 },
			},
			branchUsage: {
				input: 20,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 0.25 },
			},
			compactionUsage: {
				input: 5,
				output: 2,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 0.125 },
			},
			toolUsage: {
				input: 15,
				output: 3,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 0.375 },
			},
		});
		const footer = new FooterComponent(session, createFooterData(1));

		const statsLine = stripAnsi(footer.render(120)[1]);
		expect(statsLine).toContain("$1.250");
	});

	it("updates cached usage totals after an entry is appended", () => {
		const usage = { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } };
		const session = createSession({ sessionName: "", usage });
		const footer = new FooterComponent(session, createFooterData(1));
		expect(stripAnsi(footer.render(120)[1])).toContain("$0.500");

		session.sessionManager.getEntries().push({ type: "message", message: { role: "assistant", usage } } as never);
		expect(stripAnsi(footer.render(120)[1])).toContain("$1.000");
	});

	it("shows the latest cache hit rate when cache usage is present", () => {
		const session = createSession({
			sessionName: "",
			usage: {
				input: 100,
				output: 10,
				cacheRead: 50,
				cacheWrite: 50,
				cost: { total: 0.001 },
			},
		});
		const footer = new FooterComponent(session, createFooterData(1));

		const statsLine = stripAnsi(footer.render(120)[1]);
		expect(statsLine).toContain("CH25.0%");
	});

	it("marks Kimi Coding costs as subscription estimates", () => {
		const session = createSession({
			sessionName: "",
			provider: "kimi-coding",
			usage: {
				input: 100,
				output: 10,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 1.234 },
			},
		});
		const footer = new FooterComponent(session, createFooterData(1));

		expect(stripAnsi(footer.render(120)[1])).toContain("$1.234 (sub)");
	});

	it("marks explicitly identified subscription auth", () => {
		const session = createSession({ sessionName: "", provider: "anthropic", usingSubscription: true });
		const footer = new FooterComponent(session, createFooterData(1));

		expect(stripAnsi(footer.render(120)[1])).toContain("$0.000 (sub)");
	});

	it("does not mark generic OAuth sign-in as a subscription", () => {
		const session = createSession({
			sessionName: "",
			provider: "openrouter",
			usage: {
				input: 100,
				output: 10,
				cacheRead: 0,
				cacheWrite: 0,
				cost: { total: 1.234 },
			},
		});
		const footer = new FooterComponent(session, createFooterData(1));
		const stats = stripAnsi(footer.render(120)[1]);

		expect(stats).toContain("$1.234");
		expect(stats).not.toContain("(sub)");
	});
});
