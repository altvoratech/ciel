// Observe the actual faux provider requests and the effects of attempted calls.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { SessionManager } from "../../src/core/session-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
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

	async function invoke(name: string, args: Record<string, string>, prompt = "go") {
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
			expect(setStatus).toHaveBeenLastCalledWith("ciel-modo", mode === "plan" ? "modo: Plan" : "modo: Análise");
			expect(h.session.messages).toEqual([]);
			const path = join(h.tempDir, "file");
			const { tools, result } = await invoke("write", { path, content: "no" });
			expect(tools).toEqual(["read", "ls", "find", "grep"]);
			const readOnly = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(readOnly?.tools).toContain("- read:");
			expect(readOnly?.tools).toContain("- grep:");
			expect(readOnly?.tools).not.toMatch(/- (bash|edit|write):/);
			expect(readOnly?.rules).toContain("1-based offset");
			expect(readOnly?.rules).not.toContain("Use bash");
			expect(readOnly?.ciel).not.toContain("## Build");
			expect(readOnly?.preamble).not.toContain("run commands");
			expect(result.isError).toBe(true);
			expect(getMessageText(result)).toContain("Read-only");
			expect(h.session.systemPrompt).toContain(mode === "plan" ? "actionable plan" : "Read-only analysis");
			await expect(h.session.executeBash("echo no")).rejects.toThrow(/Read-only/);
			await expect(h.session.prompt("/ciel mudancas")).rejects.toThrow(/Build/);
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
			expect(build.tools).toEqual(["read", "bash", "edit", "write"]);
			const restored = getCurrentSystemMessage(h.session.messages)?.sections;
			expect(restored?.tools).toContain("- write:");
			expect(restored?.ciel).toContain("A aprovação do Ciel vale para uma chamada");
			expect(restored?.["ciel-modo"]).toBeFalsy();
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
		expect(h.session.systemPrompt).toContain("finalidade da chamada");
		expect(getMessageText(result)).toContain('"items":["main.ts"]');
		expect(h.session.systemPrompt).not.toContain("lib.ts");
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
		expect(h.session.systemPrompt).toContain("how you verified");
		await h.session.prompt("/ciel modo plan");
		const plan = manager.getLeafId()!;
		await h.session.navigateTree(anchor);
		expect(h.session.systemPrompt).toContain("Read-only analysis");
		expect(h.session.systemPrompt).not.toContain("ciel-instrucoes-do-modelo");
		await h.session.navigateTree(plan);
		expect(h.session.systemPrompt).toContain("actionable plan");
		expect(h.session.systemPrompt).toContain("how you verified");
		manager.appendCompaction("short", null, 10);
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.continueRecent(home, join(home, "sessions")), models });
		expect(h.session.getCallableToolNames().sort()).toEqual(["find", "grep", "ls", "read"]);
		await h.session.setModel(h.models[1]);
		expect(h.session.systemPrompt).toContain("surrounding code");
		await h.session.setModel(h.models[2]);
		expect(h.session.systemPrompt).not.toContain("ciel-instrucoes-do-modelo");
		await h.session.prompt("/ciel modo status");
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Plan");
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
			expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Plan");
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
		expect(h.eventsOfType("ciel_status").at(-1)?.text).toBe("Modo Ciel: Plan");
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
		expect(sections?.["ciel-instrucoes-do-modelo"]).toBeUndefined();
		expect(sections?.["ciel-modo"]).toContain("actionable plan");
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
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.rules).toContain("Use ciel_consulta");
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
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.["ciel-codemode"]).toBeTruthy();
	});

	it("uses the model family on the wire and removes its section on the next turn", async () => {
		h = await createHarness({ models: [{ id: "gateway/Qwen3.8-max" }] });
		const observed: (string | null | undefined)[] = [];
		for (const choice of ["on", "off", "on"]) {
			await h.session.prompt(`/ciel instrucoes ${choice}`);
			h.setResponses([
				(ctx: TranscriptContext) => {
					observed.push(getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-instrucoes-do-modelo"]);
					return fauxAssistantMessage("ok");
				},
			]);
			await h.session.prompt("go");
		}
		expect(observed[0]).toContain("existing results");
		expect(observed[1]).toBeFalsy();
		expect(observed[2]).toBe(observed[0]);
	});

	it("discovers eligible skills by task without leaking disabled skills or the full catalog", async () => {
		const loader = createTestResourceLoader();
		const skills = Array.from({ length: 15 }, (_, i) => ({
			name: i === 0 ? "private" : i === 1 ? "security" : `guide-${i}`,
			description: "security guidelines",
			filePath: join(home, `${i}.md`),
			baseDir: home,
			disableModelInvocation: i === 0,
			sourceInfo: createSyntheticSourceInfo("test", { source: "test" }),
		}));
		loader.getSkills = () => ({ skills, diagnostics: [] });
		h = await createHarness({ resourceLoader: loader });
		await h.session.prompt("/ciel modo plan");
		const { result, tools } = await invoke("ciel_skill_search", { query: "segurança" }, "guide-2");
		expect(tools).toEqual(["read", "ciel_skill_search", "ls", "find", "grep"]);
		const found = JSON.parse(getMessageText(result));
		expect(found).toHaveLength(5);
		expect(found[0]).toMatchObject({ name: "security", path: skills[1].filePath });
		expect(getMessageText(result)).not.toContain("private");
		const sections = getCurrentSystemMessage(h.session.messages)?.sections;
		expect(sections?.skills).toContain("guide-2");
		expect(sections?.tools).toContain("- ciel_skill_search:");
		expect(sections?.skills).not.toContain("guide-3");
		expect(sections?.["ciel-skills"]).toContain("ciel_skill_search");
		vi.stubEnv("CIEL_SKILLS_MODE", "native");
		h.setResponses([fauxAssistantMessage("done")]);
		await h.session.prompt("go");
		expect(getCurrentSystemMessage(h.session.messages)?.sections?.skills).toContain("guide-3");
	});
});
