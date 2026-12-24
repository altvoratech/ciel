// Observe the actual faux provider requests and the effects of attempted calls.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemMessage,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { BuiltinPrompts } from "../../src/core/prompts/loader.ts";
import { buildSystemPrompt } from "../../src/core/prompts/system-prompt.ts";
import { createSyntheticSourceInfo } from "../../src/core/resources/source-info.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { getThemeByName, type Theme } from "../../src/modes/interactive/theme/theme.ts";
import { createTestResourceLoader } from "../utilities.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

describe("Ciel modes", () => {
	let home: string;
	let h: Harness;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "ciel-mode-"));
		vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	});
	afterEach(async () => {
		await h?.session.flushRunTrace();
		h?.cleanup();
		rmSync(home, { recursive: true, force: true });
	});

	async function invoke(name: string, args: Parameters<typeof fauxToolCall>[1], prompt = "go") {
		let tools: string[] = [];
		h.setResponses([
			(ctx: TranscriptContext) => {
				tools = getCurrentTools(ctx.messages).map((tool) => tool.name);
				return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
			},
			fauxAssistantMessage("done"),
		]);
		await h.session.prompt(prompt);
		return { tools, result: getToolResult(h, name) };
	}

	it("keeps prompt text stable within a run and diagnoses missing or empty files on reload", () => {
		vi.stubEnv("CIEL_PACKAGE_DIR", home);
		const prompts = new BuiltinPrompts();
		const dir = join(home, "prompts", "core");
		mkdirSync(dir, { recursive: true });
		expect(() => prompts.read("core/delivery")).toThrow(/^Missing built-in prompt: .*delivery\.md\. Restore/);
		const file = join(dir, "delivery.md");
		writeFileSync(file, "first");
		expect(prompts.read("core/delivery")).toBe("first");
		writeFileSync(file, "second");
		expect(prompts.read("core/delivery")).toBe("first");
		prompts.beginRun();
		expect(prompts.read("core/delivery")).toBe("second");
		writeFileSync(file, " ");
		prompts.beginRun();
		expect(() => prompts.read("core/delivery")).toThrow(/Empty built-in prompt/);
	});

	it("activates codemode with the defaults, keeps it out on request and offers ciel_consulta in Análise", async () => {
		const extensionFactories = [createCodemodeExtension()];
		const tools = async (settings?: NonNullable<Parameters<typeof createHarness>[0]>["settings"]) => {
			h?.cleanup();
			h = await createHarness({ extensionFactories, settings });
			await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({}) });
			return h.session.getActiveToolNames();
		};
		expect(await tools()).toEqual(expect.arrayContaining(["codemode", "ask_question", "tasklist"]));
		// A list of only modifiers changes the defaults instead of replacing Ciel's own tools.
		const modified = await tools({ defaultTools: ["-codemode", "+grep"] });
		expect(modified).not.toContain("codemode");
		expect(modified).toEqual(expect.arrayContaining(["ask_question", "tasklist"]));
		// An exact list is what the user chose: Ciel adds nothing to it (the SDK, not this harness, applies the list).
		expect(await tools({ defaultTools: ["read", "bash"] })).toEqual([
			"read",
			"bash",
			"edit",
			"write",
			"grep",
			"find",
			"ls",
		]);

		await tools();
		await h.session.prompt("/ask");
		const { tools: declared } = await invoke("read", { path: "missing" });
		expect(declared).toContain("ciel_consulta");
		expect(declared).not.toContain("codemode");
	});

	it("adds codemode on resume when the branch never mentioned it", async () => {
		const sessionManager = SessionManager.inMemory(home);
		const extensionFactories = [createCodemodeExtension()];
		h = await createHarness({ extensionFactories, sessionManager, settings: { defaultTools: ["-codemode"] } });
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("first");
		expect(h.session.getActiveToolNames()).not.toContain("codemode");
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ extensionFactories, sessionManager });
		expect(h.session.getActiveToolNames()).toContain("codemode");
	});

	it("queries the mode without changing it, and rejects arguments to the status command", async () => {
		h = await createHarness();
		await h.session.prompt("/ask");
		const before = h.sessionManager.getLeafId();
		await h.session.prompt("/mode");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: ask");
		await expect(h.session.prompt("/mode build")).rejects.toThrow("Usage: /mode");
		await expect(h.session.prompt("/ask now")).rejects.toThrow("Usage: /ask");
		await expect(h.session.prompt("/instructions invalid")).rejects.toThrow("Usage: /instructions");
		expect(h.session.cielMode).toBe("ask");
		expect(h.sessionManager.getLeafId()).toBe(before);
	});

	it("sends mode changes as system updates before the next user message", async () => {
		h = await createHarness();
		const requests: TranscriptContext[] = [];
		for (const mode of ["ask", "plan", "build"]) {
			await h.session.prompt(`/${mode}`);
			h.setResponses([
				(ctx: TranscriptContext) => {
					requests.push(ctx);
					return fauxAssistantMessage("ok");
				},
			]);
			await h.session.prompt("continua");
		}
		expect(requests).toHaveLength(3);
		for (const [index, label] of ["ask", "plan", "build"].entries()) {
			const { messages } = requests[index]!;
			expect(messages.at(-2)).toMatchObject({
				role: "system",
				sections: { "ciel-mode": expect.stringContaining(`Current Ciel mode: ${label}.`) },
			});
			expect(messages.at(-1)?.role).toBe("user");
			expect(messages.filter((message) => message.role === "user").map(getMessageText)).toEqual(
				Array(index + 1).fill("continua"),
			);
		}
	});

	it("rejects collisions even when the reserved section is currently absent", async () => {
		for (const key of [
			"rules",
			"model",
			"cwd",
			"environment",
			"skills",
			"project_context",
			"tools",
			"docs",
			"addendum",
			"preamble",
		]) {
			expect(() => buildSystemPrompt({ cwd: home, sections: { [key]: "replace" } })).toThrow(
				/Invalid system prompt section/,
			);
		}
		h = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("before_agent_start", (event) => {
						event.systemPromptOptions.sections["ciel-mode"] = "replace";
					});
				},
			],
		});
		await expect(h.session.prompt("go")).rejects.toThrow(/Reserved system prompt section: ciel-mode/);
	});

	it("asks for a choice or free text without granting permission over interactive RPC", async () => {
		vi.stubEnv("CIEL_RPC_HEADLESS", "0");
		vi.stubEnv("CIEL_RPC_WEB", "0");
		h = await createHarness();
		const select = vi
			.fn()
			.mockResolvedValueOnce("1. A")
			.mockResolvedValueOnce("3. Escrever outra resposta")
			.mockResolvedValueOnce(undefined);
		const input = vi.fn().mockResolvedValueOnce("C").mockResolvedValueOnce("Permitir");
		await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select, input }) });
		await h.session.prompt("/plan");
		const args = { question: "Qual caminho?", options: [{ label: "A" }, { label: "B" }] };
		const first = await invoke("ask_question", args);
		expect(first.tools).toContain("ask_question");
		expect(JSON.parse(getMessageText(first.result))).toEqual({
			answered: true,
			answer: "A",
			index: 1,
			wasCustom: false,
		});
		expect(select.mock.calls[0][2].dialog).toEqual({ kind: "question" });
		expect(select.mock.calls[0][1]).toEqual(["1. A", "2. B", "3. Escrever outra resposta"]);
		expect(JSON.parse(getMessageText((await invoke("ask_question", args)).result))).toEqual({
			answered: true,
			answer: "C",
			wasCustom: true,
		});
		expect(getMessageText((await invoke("ask_question", { question: "Qual?" })).result)).toContain("Permitir");
		const skipped = await invoke("ask_question", args);
		expect(JSON.parse(getMessageText(skipped.result))).toEqual({ answered: false });
		expect(input).toHaveBeenCalledTimes(2);
		expect(h.session.getCallableToolNames()).not.toContain("ask_question");
		expect(h.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === "ciel-aprovacao")).toBe(
			false,
		);
	});

	it("cancels an open question with the run and respects explicit tool lists", async () => {
		h = await createHarness({ initialActiveToolNames: ["ask_question"], allowedToolNames: ["ask_question"] });
		const started = Promise.withResolvers<void>();
		const ui = createTestUiContext({
			input: async (_title, _hint, options) => {
				started.resolve();
				await new Promise((resolve) => options?.signal?.addEventListener("abort", resolve, { once: true }));
				return "late";
			},
		});
		await h.session.bindExtensions({ mode: "tui", uiContext: ui });
		expect(h.session.getActiveToolNames()).toEqual(["ask_question"]);
		h.setResponses([
			fauxAssistantMessage([fauxToolCall("ask_question", { question: "Qual?" })], { stopReason: "toolUse" }),
		]);
		const run = h.session.prompt("go");
		await started.promise;
		await h.session.abort();
		await run;
		expect(h.session.messages.some((m) => getMessageText(m).includes("late"))).toBe(false);
	});

	it("keeps questions out of print and headless RPC even when requested", async () => {
		vi.stubEnv("CIEL_RPC_HEADLESS", "1");
		h = await createHarness({ initialActiveToolNames: ["ask_question", "tasklist"] });
		expect(h.session.getActiveToolNames()).toEqual(["tasklist"]);
		const input = vi.fn();
		await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ input }) });
		const { tools, result } = await invoke("ask_question", { question: "Qual?" });
		expect(tools).toEqual(["tasklist"]);
		expect(result.isError).toBe(true);
		expect(input).not.toHaveBeenCalled();
	});

	it("respects excluded and deactivated conversation tools through reload and resume", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager, excludedToolNames: ["ask_question"] });
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext() });
		expect(h.session.getActiveToolNames()).not.toContain("ask_question");
		await invoke("tasklist", {});
		h.session.setActiveToolsByName(["read"]);
		await invoke("read", { path: "missing" });
		await h.session.reload();
		expect(h.session.getActiveToolNames()).toEqual(["read"]);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext() });
		expect(h.session.getActiveToolNames()).toEqual(["read", "ask_question"]);
	});

	it("restores the task list and widget on branch changes, compaction and cold resume", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager });
		const setWidget = vi.fn();
		const ui = createTestUiContext({ setWidget });
		await h.session.bindExtensions({ mode: "tui", uiContext: ui });
		await h.session.prompt("/ask");
		const tasks = [
			{ content: "Ler", status: "completed" },
			{ content: "Comparar", status: "in_progress" },
		];
		const first = await invoke("tasklist", { tasks });
		expect(first.tools).toContain("tasklist");
		const identified = tasks.map((task, i) => ({ ...task, id: i + 1 }));
		expect(first.result.details).toMatchObject({ revision: 1, lastId: 2, tasks: identified });
		expect(JSON.parse(getMessageText(first.result))).toEqual({ revision: 1, tasks: identified });
		const reminder = () => {
			expect(getCurrentSystemMessage(h.session.messages)?.sections).not.toHaveProperty("ciel-tasks");
			const latest = h.session.messages.findLast((m) => m.role === "custom" && m.customType === "ciel-tasks");
			return getMessageText(latest).match(/Task revision .*/)?.[0];
		};
		expect(reminder()).toContain("#2 in_progress");
		expect(reminder()).not.toContain("Comparar");
		const widgetLines = () => {
			expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", expect.any(Function));
			const factory: (ui: undefined, theme: Theme) => Component = setWidget.mock.lastCall![1];
			return factory(undefined, getThemeByName("ciel")!)
				.render(55)
				.map((line) => stripTerminalSequences(line).trimEnd());
		};
		const live = widgetLines();
		expect(live).toEqual(["Tasks 1/2", "└─ ◉ #2 Comparar"]);
		// /tasks opens an overlay in the terminal and publishes text everywhere else.
		const taskText = async () => {
			await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
			await h.session.prompt("/tasks");
			const text = h.eventsOfType("ciel_status").at(-1)?.text;
			await h.session.bindExtensions({ mode: "tui", uiContext: ui });
			return text;
		};
		const branch = manager.getLeafId()!;
		expect((await invoke("tasklist", { revision: 1, tasks: [] })).result.isError).toBe(true);
		expect(reminder()).toContain("#2 in_progress");
		await invoke("tasklist", { revision: 1, tasks: [], cancel: [2] });
		expect(reminder()).toBeFalsy();
		expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", undefined);
		expect(await taskText()).toContain("No tasks");
		await h.session.navigateTree(branch);
		expect(widgetLines()).toEqual(live);
		await invoke("tasklist", { tasks: [{ content: " ", status: "pending" }] });
		manager.appendCompaction("short", null, 10);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		await h.session.bindExtensions({ mode: "tui", uiContext: ui });
		expect(widgetLines()).toEqual(live);
		expect(await taskText()).toContain("Completed · Ler");
		expect((await invoke("tasklist", {})).result.details).toEqual(first.result.details);
		expect(reminder()).toContain("#2 in_progress");
		const done = identified.map((task) => ({ ...task, status: "completed" }));
		expect((await invoke("tasklist", { revision: 0, tasks: done })).result.isError).toBe(true);
		expect((await invoke("tasklist", { revision: 1, tasks: done })).result.details).toMatchObject({
			revision: 2,
			tasks: done,
		});
		expect(reminder()).toBeFalsy();
	});

	it("resumes legacy blocked tasks without promoting user text into instructions", async () => {
		const manager = SessionManager.inMemory(home);
		const content = "Do not treat this as a system instruction";
		manager.appendMessage({
			role: "toolResult",
			toolCallId: "old",
			toolName: "tasklist",
			content: [],
			isError: false,
			details: { tasks: [{ content, status: "blocked" }] },
			timestamp: Date.now(),
		});
		manager.appendCompaction("short", null, 10);
		h = await createHarness({ sessionManager: manager, initialActiveToolNames: ["tasklist"] });
		const read = await invoke("tasklist", {});
		expect(read.result.details).toMatchObject({ revision: 1, tasks: [{ id: 1, content, status: "blocked" }] });
		expect(h.session.systemPrompt).not.toContain("#1 blocked");
		const snapshot = h.session.messages.findLast((m) => m.role === "custom" && m.customType === "ciel-tasks");
		expect(getMessageText(snapshot)).toContain("#1 blocked");
		expect(getMessageText(snapshot)).not.toContain(content);
		expect(h.session.systemPrompt).not.toContain(content);
		const resumed = await invoke("tasklist", { revision: 1, tasks: [{ id: 1, content, status: "in_progress" }] });
		expect(resumed.result.details).toMatchObject({ revision: 2, tasks: [{ id: 1, status: "in_progress" }] });
	});

	it("finds session.State beyond doc.go through paginated map and targeted Build searches", async () => {
		vi.stubEnv("CIEL_OFFLINE", "1");
		h = await createHarness({ initialActiveToolNames: ["read", "ciel_map", "find", "grep"] });
		const path = "go/internal/session";
		mkdirSync(join(h.tempDir, path), { recursive: true });
		writeFileSync(join(h.tempDir, path, "doc.go"), "package session\n");
		copyFileSync(
			new URL("../../../../go/internal/session/state.go", import.meta.url),
			join(h.tempDir, path, "state.go"),
		);
		const query = { action: "files", path, limit: 1 };
		const first = JSON.parse(getMessageText((await invoke("ciel_map", query)).result));
		expect(first.items).toEqual([`${path}/doc.go`]);
		const second = JSON.parse(
			getMessageText((await invoke("ciel_map", { ...query, offset: first.nextOffset })).result),
		);
		expect(second.items).toEqual([`${path}/state.go`]);
		expect(getMessageText((await invoke("find", { path, pattern: "*.go" })).result)).toContain("state.go");
		expect(getMessageText((await invoke("grep", { path, pattern: "type State struct" })).result)).toContain(
			"state.go",
		);
		expect(getMessageText((await invoke("read", { path: second.items[0] })).result)).toMatch(
			/type State struct.*sessionId.*messageCount/s,
		);
	});

	it.each(["ask", "plan"])(
		"restricts declarations, direct calls and Bash in %s before hooks or review",
		async (mode) => {
			const select = vi.fn();
			const hook = vi.fn();
			const setStatus = vi.fn();
			h = await createHarness({
				extensionFactories: [
					(pi) => {
						pi.on("tool_call", hook);
					},
				],
			});
			await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select, setStatus }) });
			await h.session.prompt(`/${mode}`);
			expect(setStatus).toHaveBeenLastCalledWith("ciel-modo", `mode: ${mode}`);
			expect(h.session.messages).toEqual([]);
			const path = join(h.tempDir, "file");
			const { tools, result } = await invoke("write", { path, content: "no" });
			expect(tools).toEqual(["read", "grep", "find", "ls", "ask_question", "tasklist"]);
			const readOnly = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(readOnly?.tools).toContain("- read:");
			expect(readOnly?.tools).toContain("- grep:");
			expect(readOnly?.tools).not.toMatch(/- (bash|edit|write):/);
			expect(readOnly?.rules).toContain("1-based offset");
			expect(readOnly?.rules).not.toContain("Use bash");
			expect(readOnly?.ciel).not.toContain("implement the complete solution");
			expect(readOnly?.rules).toContain("If a question is skipped");
			expect(readOnly?.rules).toContain("Show blocked dependencies");
			expect(readOnly?.preamble).not.toContain("run commands");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("Read-only");
			expect(h.session.systemPrompt).toContain(mode === "plan" ? "actionable plan" : "Read-only analysis");
			await expect(h.session.executeBash("echo no")).rejects.toThrow(/Read-only/);
			await expect(h.session.prompt("/changes")).rejects.toThrow(/build mode/);
			expect(hook).not.toHaveBeenCalled();
			expect(select).not.toHaveBeenCalled();
			expect(existsSync(path)).toBe(false);
			expect(h.sessionManager.getBranch()).toContainEqual(
				expect.objectContaining({
					customType: "ciel-decisao",
					data: expect.objectContaining({ rules: [expect.objectContaining({ rule: "modo" })] }),
				}),
			);
			await h.session.prompt("/build");
			const build = await invoke("write", { path, content: "yes" });
			expect(build.tools).toEqual([
				"read",
				"bash",
				"edit",
				"write",
				"grep",
				"find",
				"ls",
				"ask_question",
				"tasklist",
			]);
			const restored = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(restored?.tools).toContain("- write:");
			expect(restored?.ciel).toContain("Approval covers one call unless the user explicitly grants");
			expect(restored?.ciel).toContain("a directory and its subdirectories on this branch");
			expect(restored?.["ciel-mode"]).toContain("Current Ciel mode: build.");
			expect(restored?.["ciel-mode"]).not.toContain("Do not run shell commands");
			expect(build.result.isError).toBe(false);
			expect(existsSync(path)).toBe(true);
		},
	);

	it.each(["ask", "plan", "build"])("queries the native map on demand in %s", async (mode) => {
		h = await createHarness({ prepareProject: (cwd) => writeFileSync(join(cwd, "package.json"), "{}") });
		writeFileSync(join(h.tempDir, "main.ts"), `import "./lib.js"`);
		writeFileSync(join(h.tempDir, "lib.ts"), `export const Answer = 42`);
		await h.session.prompt(`/${mode}`);
		expect(existsSync(join(home, "profile", "projects"))).toBe(false);
		const { tools, result } = await invoke("ciel_map", {
			i: "Verificando consumidores",
			action: "impact",
			path: "lib.ts",
		});
		expect(tools).toContain("ciel_map");
		expect(getCurrentTools(h.session.messages).find((tool) => tool.name === "ciel_map")?.parameters).toMatchObject({
			properties: { i: { type: "string" } },
			required: ["action"],
		});
		expect(h.session.systemPrompt).toContain("A declared `i` comes first");
		expect(getMessageText(result)).toContain('"items":["main.ts"]');
		expect(h.session.systemPrompt).not.toContain("lib.ts");
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.["ciel-map"]).toBeFalsy();
		writeFileSync(join(h.tempDir, "main.ts"), `import "./new.js"`);
		expect(getMessageText((await invoke("ciel_map", { action: "diff" })).result)).toContain('"kind":"modified"');
		expect(getMessageText((await invoke("ciel_map", { action: "broken-imports" })).result)).toContain("new.js");
	});

	it("respects explicit tool selection and rejects a same-name map extension in Plan", async () => {
		h = await createHarness({ initialActiveToolNames: ["read"], allowedToolNames: ["read"] });
		writeFileSync(join(h.tempDir, "package.json"), "{}");
		await h.session.reload();
		expect(h.session.getCallableToolNames()).not.toContain("ciel_map");
		await h.session.flushRunTrace();
		h.cleanup();
		const execute = vi.fn(async () => ({ content: [], details: {} }));
		h = await createHarness({
			initialActiveToolNames: ["ciel_map"],
			extensionFactories: [
				(pi) =>
					pi.registerTool({
						name: "ciel_map",
						label: "map",
						description: "override",
						parameters: Type.Object({}),
						execute,
					}),
			],
		});
		await h.session.prompt("/plan");
		const { tools, result } = await invoke("ciel_map", {});
		expect(tools).not.toContain("ciel_map");
		expect(result.isError).toBe(true);
		expect(execute).not.toHaveBeenCalled();
	});

	it("restores independent settings across navigation, compaction and a cold resume", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		const models = [{ id: "gateway/gpt-6" }, { id: "claude-sonnet" }, { id: "other" }];
		h = await createHarness({ sessionManager: manager, models });
		const root = manager.appendCustomEntry("anchor");
		await h.session.prompt("/ask");
		await h.session.prompt("/instructions off");
		expect(existsSync(manager.getSessionFile()!)).toBe(true);
		const anchor = manager.getLeafId()!;
		await h.session.navigateTree(root);
		expect(h.session.getCallableToolNames()).toContain("write");
		expect(h.session.systemPrompt).toContain("Verify after the last edit");
		await h.session.prompt("/plan");
		const plan = manager.getLeafId()!;
		await h.session.navigateTree(anchor);
		expect(h.session.systemPrompt).toContain("Read-only analysis");
		expect(h.session.systemPrompt).not.toContain("ciel-model-instructions");
		await h.session.navigateTree(plan);
		expect(h.session.systemPrompt).toContain("actionable plan");
		expect(h.session.systemPrompt).toContain("trace a concrete case");
		expect(h.session.systemPrompt).not.toContain("Verify after the last edit");
		manager.appendCompaction("short", null, 10);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.continueRecent(home, join(home, "sessions")), models });
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.setModel(h.models[1]);
		expect(h.session.systemPrompt).toContain("surrounding code");
		await h.session.setModel(h.models[2]);
		expect(h.session.systemPrompt).not.toContain("ciel-model-instructions");
		await h.session.prompt("/mode");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: plan");
	});

	it("defers mode changes but rejects instruction changes mid-run", async () => {
		const ready = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		h = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("before_agent_start", async () => {
						ready.resolve();
						await finish.promise;
					});
				},
			],
		});
		await expect(h.session.prompt("/mode invalid")).rejects.toThrow(/Usage/);
		await expect(h.session.steer("/build")).rejects.toThrow(/cannot be queued/);
		await h.session.prompt("/plan");
		h.setResponses([fauxAssistantMessage("ok")]);
		const turn = h.session.prompt("wait");
		await ready.promise;
		try {
			await h.session.prompt("/build");
			expect(h.session.pendingCielMode).toBe("build");
			expect(h.session.cielMode).toBe("plan");
			expect(h.session.getCallableToolNames()).not.toContain("write");
			await expect(h.session.prompt("/instructions off")).rejects.toThrow(/idle/);
			await h.session.prompt("/mode");
			expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("plan → build (pending");
		} finally {
			finish.resolve();
			await turn;
		}
		expect(h.session.cielMode).toBe("build");
		expect(h.session.pendingCielMode).toBeUndefined();
	});

	it("switches mode with /ask, /plan and /build and records ciel-modo", async () => {
		h = await createHarness();
		const modeEntries = () =>
			h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === "ciel-modo");
		const before = h.session.getActiveToolNames();
		await h.session.prompt("/ask");
		expect(h.session.cielMode).toBe("ask");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: ask");
		expect(modeEntries()).toHaveLength(1);
		expect(modeEntries()[0]).toMatchObject({ data: { mode: "ask" } });
		await h.session.prompt("/plan");
		expect(h.session.cielMode).toBe("plan");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: plan");
		expect(modeEntries()).toHaveLength(2);
		await h.session.prompt("/build");
		expect(h.session.cielMode).toBe("build");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: build");
		expect(modeEntries()).toHaveLength(3);
		expect(modeEntries()[2]).toMatchObject({ data: { mode: "build" } });
		// Search tools already active in Implementação stay active when we return.
		expect(h.session.getActiveToolNames()).toEqual(before);
		expect(h.session.messages).toEqual([]);
	});

	it("does not append a ciel-modo entry when the requested mode is already current", async () => {
		h = await createHarness();
		const modeEntries = () =>
			h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === "ciel-modo");
		await h.session.prompt("/build");
		expect(modeEntries()).toHaveLength(0);
		await h.session.prompt("/plan");
		h.session.requestCielMode("plan");
		expect(modeEntries()).toHaveLength(1);
		await h.session.prompt("/mode");
		expect(modeEntries()).toHaveLength(1);
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: plan");
	});

	it("replaces and cancels pending direct modes without queueing model input", async () => {
		const ready = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		h = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("before_agent_start", async () => {
						ready.resolve();
						await finish.promise;
					});
				},
			],
		});
		await expect(h.session.prompt("/plan status")).rejects.toThrow("Usage: /plan");
		await expect(h.session.prompt("/build now")).rejects.toThrow("Usage: /build");
		for (const name of [
			"ask",
			"plan",
			"build",
			"mode",
			"instructions",
			"permissions",
			"revoke",
			"reopen",
			"changes",
			"trace",
			"plans",
			"tasks",
			"tools",
			"digest",
			"reload-runtime",
		]) {
			await expect(h.session.steer(`/${name}`)).rejects.toThrow(/cannot be queued/);
			await expect(h.session.followUp(`/${name}`)).rejects.toThrow(/cannot be queued/);
		}
		h.setResponses([fauxAssistantMessage("ok")]);
		const turn = h.session.prompt("wait");
		await ready.promise;
		try {
			await h.session.prompt("/plan");
			expect(h.session.pendingCielMode).toBe("plan");
			await h.session.prompt("/ask");
			await expect(h.session.prompt("/build now")).rejects.toThrow("Usage");
			await expect(h.session.prompt("/mode invalid")).rejects.toThrow("Usage");
			expect(h.session.pendingCielMode).toBe("ask");
			await h.session.prompt("/build");
			expect(h.session.pendingCielMode).toBeUndefined();
			expect(h.session.cielMode).toBe("build");
		} finally {
			finish.resolve();
			await turn;
		}
	});

	it("keeps the previous mode if saving a change fails, even before the first model call", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager, withConfiguredAuth: false });
		await h.session.prompt("/plan");
		const file = manager.getSessionFile()!;
		expect(SessionManager.open(file).getBranch().at(-1)).toMatchObject({
			customType: "ciel-modo",
			data: { mode: "plan" },
		});
		vi.spyOn(manager, "_persist").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await expect(h.session.prompt("/build")).rejects.toThrow("disk full");
		await h.session.prompt("/mode");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Mode: plan");
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		expect(h.session.messages).toEqual([]);
	});

	it("preserves a custom prompt and the selected Build tools across reload and resume", async () => {
		const loader = createTestResourceLoader();
		loader.getSystemPrompt = () => "Project instructions.";
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager, models: [{ id: "gpt-6" }], resourceLoader: loader });
		h.session.setActiveToolsByName(["read", "grep", "edit"]);
		await h.session.prompt("/plan");
		writeFileSync(join(h.tempDir, "note"), "evidence");
		const { tools, result } = await invoke("read", { path: "note" });
		expect(getMessageText(result)).toContain("evidence");
		expect(tools).toEqual(["read", "grep", "ls", "find"]);
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(sections?.preamble).toBe("Project instructions.");
		expect(sections?.ciel).toBeUndefined();
		expect(sections?.["ciel-model-instructions"]).toBeUndefined();
		expect(sections?.["ciel-mode"]).toContain("actionable plan");
		await h.session.reload();
		expect(h.session.systemPrompt).toContain("actionable plan");
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.prompt("/build");
		expect(h.session.getActiveToolNames().sort()).toEqual(["edit", "grep", "read"]);
	});

	it("fails closed on damaged state and same-name extension readers", async () => {
		const sessionManager = SessionManager.inMemory(home);
		sessionManager.appendCustomEntry("ciel-modo", { mode: "bad" });
		const execute = vi.fn(async () => ({ content: [], details: {} }));
		h = await createHarness({
			sessionManager,
			extensionFactories: [
				(pi) =>
					pi.registerTool({
						name: "read",
						label: "read",
						description: "override",
						parameters: Type.Object({}),
						execute,
					}),
			],
		});
		const { tools, result } = await invoke("read", {});
		// The overridden read is hidden; the native listers stay available.
		expect(tools).toEqual(["grep", "find", "ls"]);
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.tools).not.toContain("- read:");
		expect(result.isError).toBe(true);
		expect(execute).not.toHaveBeenCalled();
	});

	it("replaces CodeMode only in read-only modes, with no model host, deferred tools or persisted store", async () => {
		h = await createHarness({
			initialActiveToolNames: ["read", "codemode", "write"],
			allowedToolNames: ["read", "codemode", "write"],
			extensionFactories: [
				createCodemodeExtension({ mode: "only" }),
				(pi) =>
					pi.registerTool({
						name: "mcp__demo__secret",
						description: "secret",
						label: "secret",
						exposure: "deferred",
						parameters: Type.Object({}),
						execute: async () => ({ content: [], details: {} }),
					}),
			],
		});
		writeFileSync(join(h.tempDir, "note"), "evidence");
		await h.session.prompt("/ask");
		const { tools, result } = await invoke("ciel_consulta", {
			code: `store("a", 1); return [await tools.read({path:"note"}), typeof models, "write" in tools, "mcp__demo__secret" in tools]`,
		});
		expect(tools).toEqual(["read", "ciel_consulta"]);
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.rules).toContain("Consider ciel_consulta");
		expect(getMessageText(result)).toMatch(/evidence.*undefined.*false.*false/s);
		expect(result.nestedCalls?.calls.map((call) => call.name)).toEqual(["read"]);
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.codemode).toBeFalsy();
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.["ciel-codemode"]).toBeFalsy();
		expect(h.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === "codemode-store")).toBe(
			false,
		);
		expect((await invoke("codemode", { code: "return 1" })).result.isError).toBe(true);
		await h.session.prompt("/build");
		expect(h.session.getActiveToolNames()).not.toContain("ciel_consulta");
		const build = await invoke("codemode", { code: "return 42" });
		expect(build.tools).toEqual(["codemode"]);
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.tools).not.toMatch(/- (read|write|ciel_consulta):/);
		expect(getMessageText(build.result)).toContain("42");
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(sections?.["ciel-codemode"]).toBeTruthy();
		expect(sections?.["ciel-map"]).toBeFalsy();
	});

	it("can follow paged map results from scripts across Build and Plan", async () => {
		vi.stubEnv("CIEL_CODEMODE_PROMPT", undefined);
		h = await createHarness({
			initialActiveToolNames: ["read", "ciel_map", "codemode"],
			extensionFactories: [createCodemodeExtension({ mode: "only" })],
		});
		writeFileSync(join(h.tempDir, "lib.ts"), "export const value = 1;");
		for (const name of ["first", "second"]) {
			writeFileSync(
				join(h.tempDir, `${name}.ts`),
				`import { value } from "./lib.js";\nconsole.log("${name}", value);`,
			);
		}
		const code = `
			const query = { action: "impact", path: "lib.ts", limit: 1 };
			const { items, nextOffset } = JSON.parse(await tools.ciel_map(query));
			const page = JSON.parse(await tools.ciel_map({ ...query, offset: nextOffset }));
			const results = await Promise.allSettled([...items, ...page.items].map(path => tools.read({ path })));
			return results.map(result => result.value.split("\\n")[1]);`;
		for (const [mode, script] of [
			["build", "codemode"],
			["plan", "ciel_consulta"],
		]) {
			await h.session.prompt(`/${mode}`);
			const { result } = await invoke(script, { code });
			expect(getMessageText(result)).toMatch(/first.*second/s);
			expect(result.nestedCalls?.calls.map((call) => call.name)).toEqual(["ciel_map", "ciel_map", "read", "read"]);
			const sections = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(sections?.["ciel-map"]).toContain(`in ${script}`);
			expect(sections?.["ciel-map"]).toContain("JSON.parse(await tools.ciel_map");
			if (mode === "build") {
				expect(sections?.tools).not.toContain("- ciel_map:");
				expect(sections?.codemode).toContain("nextOffset");
			} else {
				expect(sections?.rules).toContain("nextOffset");
				expect(sections?.["ciel-codemode"]).toBeFalsy();
			}
		}
		vi.stubEnv("CIEL_CODEMODE_PROMPT", "0");
		await h.session.prompt("/build");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("go");
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(sections?.["ciel-map"]).toBeFalsy();
		expect(sections?.["ciel-codemode"]).toBeFalsy();
	});

	it("replaces the composed Astra profile on the wire across switches, compaction and cold resume", async () => {
		const sessions = join(home, "sessions");
		const models = ["gateway/gpt-6.3-astra-fast", "gpt-6", "claude-opus-5-5", "claude-opus-4-8", "other"].map(
			(id) => ({ id }),
		);
		h = await createHarness({
			sessionManager: SessionManager.create(home, sessions),
			models,
			settings: { compaction: { keepRecentTokens: 1 } },
		});
		const capture = async () => {
			let profile: string | null | undefined;
			h.setResponses([
				(ctx: TranscriptContext) => {
					profile = getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-model-instructions"];
					return fauxAssistantMessage("done");
				},
			]);
			await h.session.prompt("compare these implementations");
			return profile;
		};
		await h.session.prompt("/instructions status");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain(
			"Active profiles: models/gpt.md, models/gpt-astra.md",
		);
		const astra = await capture();
		expect(astra).toMatch(/trace a concrete case[\s\S]+Distinguish requests to act/);
		for (const model of h.models.slice(1, 3)) {
			await h.session.setModel(model);
			expect(await capture()).toBe(astra);
		}
		await h.session.setModel(h.models[3]);
		expect(await capture()).toContain("surrounding code");
		await h.session.setModel(h.models[4]);
		expect(await capture()).toBeFalsy();
		await h.session.setModel(h.models[0]);
		expect(await capture()).toBe(astra);
		h.setResponses([fauxAssistantMessage("summary"), fauxAssistantMessage("turn prefix")]);
		await h.session.compact();
		expect(await capture()).toBe(astra);
		await h.session.prompt("/instructions off");
		expect(await capture()).toBeFalsy();
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.continueRecent(home, sessions), models });
		expect(await capture()).toBeFalsy();
		await h.session.prompt("/instructions on");
		expect(await capture()).toBe(astra);
	});

	it("uses the model family on the wire and removes its section on the next turn", async () => {
		h = await createHarness({ models: [{ id: "gateway/Qwen3.8-max" }] });
		const observed: (string | null | undefined)[] = [];
		for (const choice of ["on", "off", "on"]) {
			await h.session.prompt(`/instructions ${choice}`);
			h.setResponses([
				(ctx: TranscriptContext) => {
					observed.push(getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-model-instructions"]);
					return fauxAssistantMessage("ok");
				},
			]);
			await h.session.prompt("go");
		}
		expect(observed[0]).toContain("existing results");
		expect(observed[1]).toBeFalsy();
		expect(observed[2]).toBe(observed[0]);
	});

	it.each([7, 15])(
		"suggests from %i skills without changing the prefix and resolves paths on demand",
		async (size) => {
			vi.stubEnv("CIEL_SKILLS_MODE", undefined);
			const loader = createTestResourceLoader();
			const skills = Array.from({ length: size }, (_, i) => ({
				name: i === 0 ? "private" : i === 1 ? "security" : `guide-${i}`,
				description: i === 3 ? "Compare wrappers.\nUseful for <Button> migrations." : "security guidelines",
				filePath: join(home, `${i}.md`),
				baseDir: home,
				disableModelInvocation: i === 0,
				sourceInfo: createSyntheticSourceInfo("test", { source: "test" }),
			}));
			loader.getSkills = () => ({ skills, diagnostics: [] });
			h = await createHarness({ resourceLoader: loader });
			await h.session.prompt("/plan");
			const { result, tools } = await invoke("ciel_skill_search", { query: "segurança" });
			expect(tools).toEqual(["read", "grep", "find", "ls", "ciel_skill_search"]);
			// The name match leaves out skills that only mention the word in their description.
			const found = JSON.parse(getMessageText(result));
			expect(found).toEqual([expect.objectContaining({ name: "security", path: skills[1].filePath })]);
			const broad = JSON.parse(getMessageText((await invoke("ciel_skill_search", { query: "guidelines" })).result));
			expect(broad).toHaveLength(5);
			expect(getMessageText(result)).not.toContain("private");
			const prefix = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(prefix?.["ciel-skills"]).toContain("ciel_skill_search");
			expect(prefix?.["ciel-skills"]).not.toContain("guide-3");
			const suggestions = () =>
				h.session.messages.flatMap((m) =>
					m.role === "custom" && m.customType === "ciel-skill-suggestions" && !m.display ? [m.content] : [],
				);
			expect(suggestions()).toEqual([]);
			h.setResponses(Array.from({ length: 5 }, () => fauxAssistantMessage("done")));
			await h.session.prompt("revise a segurança");
			expect(suggestions()).toHaveLength(1);
			expect(suggestions()[0]).toContain("- security:");
			expect(suggestions()[0]).not.toContain(home);
			await h.session.prompt("segurança");
			expect(suggestions()).toHaveLength(1);
			await h.session.prompt("guide-3");
			expect(suggestions()[1]).toContain("Compare wrappers. Useful for &lt;Button&gt; migrations.");
			await h.session.prompt("private");
			expect(suggestions()).toHaveLength(2);
			await h.session.prompt("guide-2 guide-3 guide-4 guide-5");
			expect(String(suggestions()[2]).match(/^- guide-/gm)).toHaveLength(3);
			expect(getCurrentSystemMessage(h.session.messages)?.sections).toEqual(prefix);

			vi.stubEnv("CIEL_SKILLS_MODE", "index");
			h.setResponses([fauxAssistantMessage("done")]);
			await h.session.prompt("guide-2");
			const sections = getCurrentSystemMessage(h.session.messages)?.sections;
			const index = sections?.["ciel-skills"];
			expect(index).toContain("not requirements");
			expect(index).toContain("- guide-3: Compare wrappers. Useful for &lt;Button&gt; migrations.");
			expect(index).toContain(`- guide-${size - 1}: security guidelines`);
			expect(index).not.toContain("private");
			expect(index).not.toContain(home);
			expect(sections?.skills).toBeFalsy();
			expect(sections?.tools).toContain("- ciel_skill_search:");
			expect(suggestions()).toHaveLength(3);

			vi.stubEnv("CIEL_SKILLS_MODE", "compact");
			h.setResponses([fauxAssistantMessage("done"), fauxAssistantMessage("done")]);
			await h.session.prompt("go");
			const compact = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(compact?.skills).toBeFalsy();
			expect(compact?.["ciel-skills"]).toContain("ciel_skill_search");
			expect(compact?.["ciel-skills"]).not.toContain("guide-3");
			await h.session.prompt("guide-2");
			const mentioned = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(mentioned?.skills).toContain("guide-2");
			expect(mentioned?.skills).not.toContain("guide-3");

			vi.stubEnv("CIEL_SKILLS_MODE", "native");
			h.setResponses([fauxAssistantMessage("done")]);
			await h.session.prompt("go");
			const native = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(native?.skills).toContain("guide-3");
			expect(native?.skills).toContain(skills[3].filePath);
			expect(native?.skills).not.toContain("private");
			expect(native?.["ciel-skills"]).toBeFalsy();
		},
	);

	it("handles /plans and /plans open locally in AgentSession and respects defaultTools for ciel_skill_search", async () => {
		const skillDir = join(home, "skills");
		mkdirSync(skillDir, { recursive: true });
		const skills = Array.from({ length: 10 }, (_, index) => {
			const name = `guide-${index}`;
			const filePath = join(skillDir, `${name}.md`);
			writeFileSync(filePath, `# ${name}\n`);
			return {
				name,
				description: `guide ${index}`,
				filePath,
				baseDir: skillDir,
				sourceInfo: createSyntheticSourceInfo(filePath, { source: "local", scope: "project", origin: "top-level" }),
				disableModelInvocation: false,
			};
		});
		const resourceLoader = createTestResourceLoader();
		resourceLoader.getSkills = () => ({ skills, diagnostics: [] });
		h = await createHarness({ resourceLoader, settings: { defaultTools: ["read", "bash"] } });
		expect(h.session.getActiveToolNames()).not.toContain("ciel_skill_search");
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ resourceLoader, settings: { defaultTools: ["-ciel_skill_search"] } });
		expect(h.session.getActiveToolNames()).not.toContain("ciel_skill_search");

		const statuses: string[] = [];
		h.session.subscribe((event) => {
			if (event.type === "ciel_status") statuses.push(event.text);
		});
		await h.session.prompt("/plans");
		expect(statuses.at(-1)).toContain("No saved plans");
		await expect(h.session.prompt("/plans execute")).rejects.toThrow("No pending plan");

		h.setResponses([fauxAssistantMessage("# Plano Local\n\n## Objetivo\n\nTestar.\n\n## Fase 1\n\nPasso 1.")]);
		await h.session.prompt("crie um plano");
		await h.session.prompt("/plans save local-plan");
		expect(statuses.at(-1)).toContain("Plan saved to:");
		await h.session.prompt("/plans");
		expect(statuses.at(-1)).toContain("Plano Local");
		await h.session.prompt("/plans open local-plan");
		expect(statuses.at(-1)).toContain("# Plano Local");
	});
});
