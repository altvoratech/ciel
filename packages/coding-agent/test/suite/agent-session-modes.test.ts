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
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { BuiltinPrompts } from "../../src/core/prompts/loader.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { buildSystemPrompt } from "../../src/core/system-prompt.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createTestResourceLoader } from "../utilities.ts";
import { createHarness, createTestUiContext, getMessageText, getToolResult, type Harness } from "./harness.ts";

describe("Ciel modes", () => {
	let home: string;
	let h: Harness;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "ciel-mode-"));
		vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	});
	afterEach(() => {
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

	it("accepts the interface labels as mode names", async () => {
		h = await createHarness();
		await h.session.prompt("/ciel modo planejamento");
		expect(h.session.cielMode).toBe("plan");
		await h.session.prompt("/ciel modo Implementação");
		expect(h.session.cielMode).toBe("build");
		await h.session.prompt("/ciel modo analise");
		expect(h.session.cielMode).toBe("ask");
		await expect(h.session.prompt("/ciel modo escrever")).rejects.toThrow("Uso: /ciel modo");
	});

	it("sends mode changes as system updates before the next user message", async () => {
		h = await createHarness();
		const requests: TranscriptContext[] = [];
		for (const mode of ["ask", "plan", "build"]) {
			await h.session.prompt(`/ciel modo ${mode}`);
			h.setResponses([
				(ctx: TranscriptContext) => {
					requests.push(ctx);
					return fauxAssistantMessage("ok");
				},
			]);
			await h.session.prompt("continua");
		}
		expect(requests).toHaveLength(3);
		for (const [index, label] of ["Análise (ask)", "Planejamento (plan)", "Implementação (build)"].entries()) {
			const { messages } = requests[index]!;
			expect(messages.at(-2)).toMatchObject({
				role: "system",
				sections: { "ciel-mode": expect.stringContaining(label) },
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

	it.each(["tui", "rpc"] as const)(
		"asks for a choice or free text without granting permission in %s",
		async (mode) => {
			vi.stubEnv("CIEL_RPC_HEADLESS", "0");
			vi.stubEnv("CIEL_RPC_WEB", "0");
			h = await createHarness();
			const select = vi
				.fn()
				.mockResolvedValueOnce("A")
				.mockResolvedValueOnce("Escrever outra resposta")
				.mockResolvedValueOnce(undefined);
			const input = vi.fn().mockResolvedValueOnce("C").mockResolvedValueOnce("Permitir");
			await h.session.bindExtensions({ mode, uiContext: createTestUiContext({ select, input }) });
			await h.session.prompt("/ciel modo plan");
			const args = { question: "Qual caminho?", options: ["A", "B"] };
			const first = await invoke("ask_question", args);
			expect(first.tools).toContain("ask_question");
			expect(JSON.parse(getMessageText(first.result))).toEqual({ answered: true, answer: "A" });
			expect(select.mock.calls[0][2].dialog).toEqual({ kind: "question" });
			expect(select.mock.calls[0][1]).toEqual(["A", "B", "Escrever outra resposta"]);
			expect(JSON.parse(getMessageText((await invoke("ask_question", args)).result))).toEqual({
				answered: true,
				answer: "C",
			});
			expect(getMessageText((await invoke("ask_question", { question: "Qual?" })).result)).toContain("Permitir");
			const skipped = await invoke("ask_question", args);
			expect(JSON.parse(getMessageText(skipped.result))).toEqual({ answered: false });
			expect(input).toHaveBeenCalledTimes(2);
			expect(h.session.getCallableToolNames()).not.toContain("ask_question");
			expect(
				h.sessionManager.getBranch().some((e) => e.type === "custom" && e.customType === "ciel-aprovacao"),
			).toBe(false);
		},
	);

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
		await h.session.prompt("/ciel modo análise");
		const tasks = [
			{ content: "Ler", status: "completed" },
			{ content: "Comparar", status: "in_progress" },
		];
		const first = await invoke("tasklist", { tasks });
		expect(first.tools).toContain("tasklist");
		expect(first.result.details).toEqual({ tasks });
		expect(JSON.parse(getMessageText(first.result))).toEqual({ tasks });
		expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", ["Tarefas: 1/2 · Em andamento · Comparar"]);
		const branch = manager.getLeafId()!;
		await invoke("tasklist", { tasks: [] });
		expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", undefined);
		await h.session.prompt("/ciel tarefas");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("Nenhuma tarefa");
		await h.session.navigateTree(branch);
		expect(setWidget).toHaveBeenLastCalledWith("ciel-tarefas", [expect.stringContaining("Comparar")]);
		await invoke("tasklist", { tasks: [{ content: " ", status: "pending" }] });
		manager.appendCompaction("short", null, 10);
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		await h.session.bindExtensions({ mode: "tui", uiContext: ui });
		await h.session.prompt("/ciel tarefas");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toContain("Concluída · Ler");
		expect((await invoke("tasklist", {})).result.details).toEqual({ tasks });
	});

	it("finds session.State beyond doc.go through paginated map and targeted Build searches", async () => {
		vi.stubEnv("CIEL_OFFLINE", "1");
		h = await createHarness({ initialActiveToolNames: ["read", "ciel_map", "find", "grep"] });
		const path = "internal/session";
		mkdirSync(join(h.tempDir, path), { recursive: true });
		writeFileSync(join(h.tempDir, path, "doc.go"), "package session\n");
		copyFileSync(
			new URL("../../../../internal/session/state.go", import.meta.url),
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

	it.each(["análise", "plan"])(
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
			await h.session.prompt(`/ciel modo ${mode}`);
			expect(setStatus).toHaveBeenLastCalledWith(
				"ciel-modo",
				mode === "plan" ? "modo: Planejamento" : "modo: Análise",
			);
			expect(h.session.messages).toEqual([]);
			const path = join(h.tempDir, "file");
			const { tools, result } = await invoke("write", { path, content: "no" });
			expect(tools).toEqual(["read", "ask_question", "tasklist", "ls", "find", "grep"]);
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
			await expect(h.session.prompt("/ciel mudancas")).rejects.toThrow(/Implementação/);
			expect(hook).not.toHaveBeenCalled();
			expect(select).not.toHaveBeenCalled();
			expect(existsSync(path)).toBe(false);
			expect(h.sessionManager.getBranch()).toContainEqual(
				expect.objectContaining({
					customType: "ciel-decisao",
					data: expect.objectContaining({ rules: [expect.objectContaining({ rule: "modo" })] }),
				}),
			);
			await h.session.prompt("/ciel modo build");
			const build = await invoke("write", { path, content: "yes" });
			expect(build.tools).toEqual(["read", "bash", "edit", "write", "ask_question", "tasklist"]);
			const restored = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(restored?.tools).toContain("- write:");
			expect(restored?.ciel).toContain("Approval covers one call");
			expect(restored?.["ciel-mode"]).toContain("Implementação (build)");
			expect(restored?.["ciel-mode"]).not.toContain("Do not run shell commands");
			expect(build.result.isError).toBe(false);
			expect(existsSync(path)).toBe(true);
		},
	);

	it.each(["análise", "plan", "build"])("queries the native map on demand in %s", async (mode) => {
		h = await createHarness({ prepareProject: (cwd) => writeFileSync(join(cwd, "package.json"), "{}") });
		writeFileSync(join(h.tempDir, "main.ts"), `import "./lib.js"`);
		writeFileSync(join(h.tempDir, "lib.ts"), `export const Answer = 42`);
		await h.session.prompt(`/ciel modo ${mode}`);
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
	});

	it("respects explicit tool selection and rejects a same-name map extension in Plan", async () => {
		h = await createHarness({ initialActiveToolNames: ["read"], allowedToolNames: ["read"] });
		writeFileSync(join(h.tempDir, "package.json"), "{}");
		await h.session.reload();
		expect(h.session.getCallableToolNames()).not.toContain("ciel_map");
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
		await h.session.prompt("/ciel modo plan");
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
		await h.session.prompt("/ciel modo analise");
		await h.session.prompt("/ciel instrucoes off");
		expect(existsSync(manager.getSessionFile()!)).toBe(true);
		const anchor = manager.getLeafId()!;
		await h.session.navigateTree(root);
		expect(h.session.getCallableToolNames()).toContain("write");
		expect(h.session.systemPrompt).toContain("Verify after the last edit");
		await h.session.prompt("/ciel modo plan");
		const plan = manager.getLeafId()!;
		await h.session.navigateTree(anchor);
		expect(h.session.systemPrompt).toContain("Read-only analysis");
		expect(h.session.systemPrompt).not.toContain("ciel-model-instructions");
		await h.session.navigateTree(plan);
		expect(h.session.systemPrompt).toContain("actionable plan");
		expect(h.session.systemPrompt).toContain("Treat follow-up messages");
		expect(h.session.systemPrompt).not.toContain("Verify after the last edit");
		manager.appendCompaction("short", null, 10);
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.continueRecent(home, join(home, "sessions")), models });
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.setModel(h.models[1]);
		expect(h.session.systemPrompt).toContain("surrounding code");
		await h.session.setModel(h.models[2]);
		expect(h.session.systemPrompt).not.toContain("ciel-model-instructions");
		await h.session.prompt("/ciel modo status");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Planejamento");
	});

	it("keeps local commands out of model input and refuses mid-turn changes", async () => {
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
		await expect(h.session.prompt("/ciel modo invalid")).rejects.toThrow(/Uso/);
		await expect(h.session.steer("/ciel modo build")).rejects.toThrow(/cannot be queued/);
		await h.session.prompt("/ciel modo plan");
		h.setResponses([fauxAssistantMessage("ok")]);
		const turn = h.session.prompt("wait");
		await ready.promise;
		try {
			await expect(h.session.prompt("/ciel modo build")).rejects.toThrow(/ociosa/);
			await expect(h.session.prompt("/ciel instrucoes off")).rejects.toThrow(/ociosa/);
			await h.session.prompt("/ciel modo status");
			expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Planejamento");
		} finally {
			finish.resolve();
			await turn;
		}
	});

	it("keeps the previous mode if saving a change fails, even before the first model call", async () => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager, withConfiguredAuth: false });
		await h.session.prompt("/ciel modo plan");
		const file = manager.getSessionFile()!;
		expect(SessionManager.open(file).getBranch().at(-1)).toMatchObject({
			customType: "ciel-modo",
			data: { mode: "plan" },
		});
		vi.spyOn(manager, "_persist").mockImplementationOnce(() => {
			throw new Error("disk full");
		});
		await expect(h.session.prompt("/ciel modo build")).rejects.toThrow("disk full");
		await h.session.prompt("/ciel modo status");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Planejamento");
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		expect(h.session.messages).toEqual([]);
	});

	it("preserves a custom prompt and the selected Build tools across reload and resume", async () => {
		const loader = createTestResourceLoader();
		loader.getSystemPrompt = () => "Project instructions.";
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager, models: [{ id: "gpt-6" }], resourceLoader: loader });
		h.session.setActiveToolsByName(["read", "grep", "edit"]);
		await h.session.prompt("/ciel modo plan");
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
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.prompt("/ciel modo build");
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
		expect(tools).toEqual(["ls", "find", "grep"]);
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
		await h.session.prompt("/ciel modo ask");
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
		await h.session.prompt("/ciel modo build");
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
			await h.session.prompt(`/ciel modo ${mode}`);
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
		await h.session.prompt("/ciel modo build");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("go");
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(sections?.["ciel-map"]).toBeFalsy();
		expect(sections?.["ciel-codemode"]).toBeFalsy();
	});

	it("uses the model family on the wire and removes its section on the next turn", async () => {
		h = await createHarness({ models: [{ id: "gateway/Qwen3.8-max" }] });
		const observed: (string | null | undefined)[] = [];
		for (const choice of ["on", "off", "on"]) {
			await h.session.prompt(`/ciel instrucoes ${choice}`);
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

	it.each([7, 15])("resolves paths on demand with a catalog of %i skills", async (size) => {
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
		await h.session.prompt("/ciel modo plan");
		const { result, tools } = await invoke("ciel_skill_search", { query: "segurança" });
		expect(tools).toEqual(["read", "ciel_skill_search", "ls", "find", "grep"]);
		const found = JSON.parse(getMessageText(result));
		expect(found).toHaveLength(5);
		expect(found[0]).toMatchObject({ name: "security", path: skills[1].filePath });
		expect(getMessageText(result)).not.toContain("private");
		const compact = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(compact?.skills).toBeFalsy();
		expect(compact?.["ciel-skills"]).toContain("ciel_skill_search");
		expect(compact?.["ciel-skills"]).not.toContain("guide-3");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("guide-2");
		const mentioned = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(mentioned?.skills).toContain("guide-2");
		expect(mentioned?.skills).not.toContain("guide-3");

		vi.stubEnv("CIEL_SKILLS_MODE", "index");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("go");
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		const index = sections?.["ciel-skills"];
		expect(index).toContain("not requirements");
		expect(index).toContain("- guide-3: Compare wrappers. Useful for &lt;Button&gt; migrations.");
		expect(index).toContain(`- guide-${size - 1}: security guidelines`);
		expect(index).not.toContain("private");
		expect(index).not.toContain(home);
		expect(sections?.skills).toBeFalsy();
		expect(sections?.tools).toContain("- ciel_skill_search:");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("guide-2");
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.["ciel-skills"]).toBe(index);

		vi.stubEnv("CIEL_SKILLS_MODE", "native");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("go");
		const native = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(native?.skills).toContain("guide-3");
		expect(native?.skills).toContain(skills[3].filePath);
		expect(native?.skills).not.toContain("private");
		expect(native?.["ciel-skills"]).toBeFalsy();
	});
});
