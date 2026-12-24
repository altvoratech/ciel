import { describe, expect, test } from "vitest";
import { getDocsPath } from "../src/config.ts";
import { buildSystemPrompt, buildSystemPromptSections } from "../src/core/prompts/system-prompt.ts";
import type { Skill } from "../src/core/resources/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/resources/source-info.ts";

const testSkill: Skill = {
	name: "test-skill",
	description: "A test skill.",
	filePath: "/skills/test-skill/SKILL.md",
	baseDir: "/skills/test-skill",
	sourceInfo: createSyntheticSourceInfo("/skills/test-skill/SKILL.md", { source: "test" }),
	disableModelInvocation: false,
};

describe("buildSystemPrompt", () => {
	describe("empty tools", () => {
		test("shows (none) for empty tools list", () => {
			const prompt = buildSystemPrompt({
				selectedTools: [],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("<tools>\n(none)\n");
		});

		test("leaves rules empty without tools: style lives in Ciel's communication section", () => {
			const prompt = buildSystemPrompt({
				selectedTools: [],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).not.toContain("Be concise");
			expect(prompt).not.toContain("Show file paths");
		});
	});

	describe("prompt structure", () => {
		test("keeps the default and custom prompt prefixes exact", () => {
			const defaultPrompt = buildSystemPrompt({ cwd: "/tmp", selectedTools: [], contextFiles: [], skills: [] });
			const customPrompt = buildSystemPrompt({
				customPrompt: "You are Exact.",
				cwd: "/tmp",
				selectedTools: [],
				contextFiles: [],
				skills: [],
			});

			expect(defaultPrompt.startsWith("You are Ciel's coding assistant, running in the Ciel harness")).toBe(true);
			expect(customPrompt.startsWith("You are Exact.\n\n<cwd>")).toBe(true);
		});

		test("names the model before the working directory, also with a custom prompt", () => {
			const model = { id: "qwen/qwen4-35b-a3b", name: "Qwen4 35B A3B", provider: "openrouter" };
			const prompt = buildSystemPrompt({ cwd: "/tmp", model, selectedTools: [], contextFiles: [], skills: [] });
			expect(prompt).toContain(
				"<model>\nYou are powered by the model Qwen4 35B A3B (id: qwen/qwen4-35b-a3b, provider: openrouter).\n</model>\n\n<cwd>",
			);

			const custom = buildSystemPrompt({
				customPrompt: "You are Exact.",
				cwd: "/tmp",
				model: { ...model, name: model.id },
			});
			expect(custom).toBe(
				"You are Exact.\n\n<model>\nYou are powered by the model qwen/qwen4-35b-a3b (provider: openrouter).\n</model>\n\n<cwd>\n/tmp\n</cwd>",
			);
			expect(buildSystemPrompt({ cwd: "/tmp" })).not.toContain("<model>");
		});

		test("preserves an exact forced prompt without sections", () => {
			expect(buildSystemPrompt({ forceSystemPrompt: "exact", cwd: "/tmp" })).toBe("exact");
		});

		test("maps appended instructions and project context to stable sections", () => {
			const prompt = buildSystemPrompt({
				customPrompt: "You are Exact.",
				appendSystemPrompt: "Additional instructions.",
				contextFiles: [{ path: "/tmp/AGENTS.md", content: "Project instructions." }],
				selectedTools: [],
				skills: [],
				cwd: "/tmp",
			});

			expect(prompt).toContain("<addendum>\nAdditional instructions.\n</addendum>");
			expect(prompt).toContain(
				'<project_context>\nProject-specific instructions and guidelines:\n\n<project_instructions path="/tmp/AGENTS.md">',
			);
			expect(prompt).toContain("<cwd>\n/tmp\n</cwd>");
		});

		test("puts harness sections first and the project's instructions last", () => {
			const sections = buildSystemPromptSections({
				appendSystemPrompt: "Additional instructions.",
				contextFiles: [{ path: "/tmp/AGENTS.md", content: "Project instructions." }],
				sections: { ciel: "Harness rules." },
				cwd: "/tmp",
			});
			expect(Object.keys(sections)).toEqual([
				"preamble",
				"tools",
				"rules",
				"docs",
				"cwd",
				"ciel",
				"addendum",
				"project_context",
			]);
			expect(sections.preamble).toContain("a provider identity line before this text describes only the connection");
		});
	});

	describe("default tools", () => {
		test("includes all default tools when snippets are provided", () => {
			const prompt = buildSystemPrompt({
				toolSnippets: {
					read: "Read file contents",
					bash: "Execute bash commands",
					edit: "Make surgical edits",
					write: "Create or overwrite files",
					grep: "Search file contents",
					find: "Find paths",
					ls: "List a directory",
				},
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- read:");
			expect(prompt).toContain("- bash:");
			expect(prompt).toContain("- edit:");
			expect(prompt).toContain("- write:");
			expect(prompt).toContain("- grep:");
			expect(prompt).toContain("- find:");
			expect(prompt).toContain("- ls:");
			expect(prompt).not.toContain("Search file names and contents through bash");
		});

		test.each([
			[["bash"], "Search file names and contents through bash with rg or fd."],
			[["powershell"], "Search file names and contents through PowerShell."],
			[["bash", "powershell"], "Search file names and contents through bash with rg or fd."],
		] as const)("uses shell-specific guidance for %j", (selectedTools, expected) => {
			const prompt = buildSystemPrompt({
				selectedTools: [...selectedTools],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain(expected);
		});

		test("shares delegation rules only across declared delegates", () => {
			const selectedTools = ["ciel_delegate", "subagent"];
			const options = { cwd: "/tmp", selectedTools };
			expect(buildSystemPrompt(options).match(/When delegating/g)).toHaveLength(1);
			expect(buildSystemPrompt({ ...options, hiddenTools: selectedTools })).not.toContain("When delegating");
		});

		test("instructs models to resolve Ciel docs and examples under absolute base paths", () => {
			const prompt = buildSystemPrompt({
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("questions about Ciel itself or changes to its harness");
			expect(prompt).toContain(`Guides: ${getDocsPath()} (extensions,`);
			expect(prompt).toContain("environment-variables, mcp, codemode");
			expect(prompt).toContain(
				"Resolve docs/... and examples/... against their respective directories, not the working directory.",
			);
			expect(prompt).toContain("Before changing the harness, read the relevant guides and examples in full.");
		});
	});

	describe("custom tool snippets", () => {
		test("includes custom tools in available tools section when promptSnippet is provided", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				toolSnippets: {
					dynamic_tool: "Run dynamic test behavior",
				},
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- dynamic_tool: Run dynamic test behavior");
		});

		test("lists declared tools in order, including Ciel and MCP tools without snippets", () => {
			const { tools } = buildSystemPromptSections({
				selectedTools: ["read", "ciel_history", "hidden_tool", "ciel_metrics", "mcp__docs__search"],
				hiddenTools: ["hidden_tool"],
				toolSnippets: { read: "Read files" },
				cwd: process.cwd(),
			});

			expect(tools).toBe(
				[
					"<tools>",
					"- read: Read files",
					"- ciel_history",
					"- ciel_metrics",
					"- mcp__docs__search",
					"Use the tool declarations for descriptions and exact parameters.",
					"</tools>",
				].join("\n"),
			);
		});
	});

	describe("prompt guidelines", () => {
		test("appends promptGuidelines to default guidelines", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				promptGuidelines: ["Use dynamic_tool for project summaries."],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- Use dynamic_tool for project summaries.");
		});

		test("deduplicates and trims promptGuidelines", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				promptGuidelines: ["Use dynamic_tool for summaries.", "  Use dynamic_tool for summaries.  ", "   "],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt.match(/- Use dynamic_tool for summaries\./g)).toHaveLength(1);
		});
	});

	describe("skills", () => {
		test.each([
			{ name: "default prompt", customPrompt: undefined },
			{ name: "custom prompt", customPrompt: "Custom system prompt" },
		])("includes skills with only bash in the $name", ({ customPrompt }) => {
			const prompt = buildSystemPrompt({
				customPrompt,
				selectedTools: ["bash"],
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("<skills>");
			expect(prompt).toContain("<available_skills>");
			expect(prompt).toContain("<name>test-skill</name>");
			expect(prompt).toContain("Use bash to load a skill's file");
			expect(prompt).toContain(
				"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
			);
		});

		test("omits skills without read or bash", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["write"],
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

			expect(prompt).not.toContain("<available_skills>");
		});
	});

	// #10343
	describe("hidden tools", () => {
		const build = (hiddenTools: string[]) =>
			buildSystemPrompt({
				selectedTools: ["read", "bash", "run"],
				hiddenTools,
				toolSnippets: { read: "Read files", bash: "Run commands", run: "Run a task" },
				toolGuidelines: { read: ["Use read for files."], run: ["Prefer run."] },
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

		test("leaves hidden tools out of the tool list and rules", () => {
			const prompt = build(["read", "bash"]);

			expect(prompt).toContain("<tools>\n- run: Run a task\n");
			expect(prompt).not.toContain("- read: ");
			expect(prompt).not.toContain("Use read for files.");
			expect(prompt).not.toContain("Use bash for file operations");
			expect(prompt).toContain("- Prefer run.");
		});

		test("keeps skills without naming a hidden reader", () => {
			expect(build(["read", "bash"])).toContain("\nLoad a skill's file if you choose to apply it.");
			expect(build(["read"])).toContain("Use bash to load a skill's file");
			expect(build([])).toContain("Use the read tool to load a skill's file");
		});
	});
});
