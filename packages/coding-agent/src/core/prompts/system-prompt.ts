/**
 * System prompt construction and project context loading
 */

import { getSystemMessageText } from "@earendil-works/pi-ai";
import { APP_TITLE, getDocsPath, getExamplesPath, getReadmePath } from "../../config.ts";
import { formatSkillsForPrompt, type Skill } from "../resources/skills.ts";
import { DEFAULT_TOOL_NAMES } from "../settings/settings-defaults.ts";

export interface BuildSystemPromptOptions {
	/** Custom system prompt (replaces the default prefix). */
	customPrompt?: string;
	/** Exact full prompt replacement set by a before_agent_start handler. */
	forceSystemPrompt?: string;
	/** Tools to include in the prompt. Defaults to DEFAULT_TOOL_NAMES. */
	selectedTools?: string[];
	/**
	 * Selected tools whose declarations requests leave out (`prepareLoadout` hidden declarations).
	 * They are reachable only through another tool, so the tool list and rules leave them out too.
	 */
	hiddenTools?: string[];
	/** Optional one-line tool snippets keyed by tool name. */
	toolSnippets?: Record<string, string>;
	/** Guideline bullets contributed by each tool, keyed by tool name. */
	toolGuidelines?: Record<string, string[]>;
	/** Additional guideline bullets appended to the default system prompt rules. */
	promptGuidelines?: string[];
	/** Text appended from user configuration before project context, skills, and cwd. */
	appendSystemPrompt?: string;
	/** Additional XML-wrapped prompt sections keyed by tag name. */
	sections?: Record<string, string>;
	/**
	 * Model the prompt is sent to, rendered as the `model` section. Agent sessions set it from the
	 * request's model, so it follows model switches.
	 */
	model?: SystemPromptModel;
	/** Language, date and system, rendered as the `environment` section. Agent sessions set it on each request. */
	environment?: string;
	/** Working directory. */
	cwd: string;
	/** Pre-loaded context files. */
	contextFiles?: Array<{ path: string; content: string }>;
	/** Pre-loaded skills. */
	skills?: Skill[];
}

/** Identity of the model a system prompt is sent to. */
export interface SystemPromptModel {
	id: string;
	name: string;
	provider: string;
}

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
};

/**
 * Ordered system prompt sections, keyed by name. `preamble` is untagged text; every other
 * section is wrapped in a tag of the same name so the model can match later updates to it.
 * These become `SystemMessage.sections` in the transcript.
 */
export type SystemPromptSections = Record<string, string>;

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;
const reservedSections = new Set([
	"preamble",
	"tools",
	"rules",
	"docs",
	"addendum",
	"project_context",
	"skills",
	"model",
	"cwd",
	"environment",
]);
/** Normalize prompt input into the mutable, collection-complete shape exposed to extensions. */
export function normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions {
	return {
		customPrompt: input.customPrompt,
		forceSystemPrompt: input.forceSystemPrompt,
		selectedTools: [...(input.selectedTools ?? DEFAULT_TOOL_NAMES)],
		hiddenTools: [...(input.hiddenTools ?? [])],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		toolGuidelines: Object.fromEntries(
			Object.entries(input.toolGuidelines ?? {}).map(([name, guidelines]) => [name, [...guidelines]]),
		),
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		model: input.model ? { ...input.model } : undefined,
		environment: input.environment,
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
		skills: (input.skills ?? []).map((skill) => ({ ...skill })),
	};
}

function renderProjectContext(contextFiles: Array<{ path: string; content: string }>): string {
	return [
		"Project-specific instructions and guidelines:",
		...contextFiles.map(
			({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
}

function buildRules(
	selectedTools: string[],
	toolGuidelines: Record<string, string[]>,
	promptGuidelines: string[],
): string {
	const rules: string[] = [];
	const seen = new Set<string>();
	const addRule = (rule: string): void => {
		const normalized = rule.trim();
		if (!normalized || seen.has(normalized)) return;
		seen.add(normalized);
		rules.push(normalized);
	};

	const hasBash = selectedTools.includes("bash");
	const hasPowerShell = selectedTools.includes("powershell");
	const hasGrep = selectedTools.includes("grep");
	const hasFind = selectedTools.includes("find");
	const hasLs = selectedTools.includes("ls");

	if (selectedTools.includes("read"))
		addRule("Use read with path; for long files use a 1-based offset and a line limit.");
	if (hasGrep) addRule("Use grep with pattern and a scoped path to locate symbols or text.");
	if (hasFind) addRule("Use find with a glob pattern to locate files by name.");
	if (hasLs) addRule("Use ls to inspect a directory when its layout matters.");
	if (selectedTools.includes("ciel_consulta")) {
		addRule(
			"Consider ciel_consulta for comparisons or filtering. Prefer a direct call for one lookup. Await independent readers with Promise.allSettled; return relevant evidence and any gaps.",
		);
	}
	if (hasPowerShell) addRule("PowerShell requires interactive review.");
	if (hasBash) addRule("Use bash for commands and checks. Keep targets explicit and inspect the exit status.");
	// Without dedicated finders the shell searches; reading stays with read.
	if ((hasBash || hasPowerShell) && !hasGrep && !hasFind && !hasLs) {
		addRule(`Search file names and contents through ${hasBash ? "bash with rg or fd" : "PowerShell"}.`);
	}

	for (const name of selectedTools) {
		for (const rule of toolGuidelines[name] ?? []) addRule(rule);
	}
	if (selectedTools.includes("ciel_delegate") || selectedTools.includes("subagent"))
		addRule("When delegating, include the goal and relevant paths. Inspect every result before reporting success.");
	for (const rule of promptGuidelines) addRule(rule);
	return rules.map((rule) => `- ${rule}`).join("\n");
}

function renderModel({ id, name, provider }: SystemPromptModel): string {
	const details = name === id ? `provider: ${provider}` : `id: ${id}, provider: ${provider}`;
	return `You are powered by the model ${name} (${details}).`;
}

/** Build the ordered, independently replaceable sections of the structured system prompt. */
export function buildSystemPromptSections(input: BuildSystemPromptOptions): SystemPromptSections {
	const options = normalizeBuildSystemPromptOptions(input);
	const {
		customPrompt,
		selectedTools,
		hiddenTools,
		toolSnippets,
		toolGuidelines,
		promptGuidelines,
		appendSystemPrompt,
		sections: customSections,
		model,
		environment,
		cwd,
		contextFiles,
		skills,
	} = options;

	for (const name of Object.keys(customSections)) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || reservedSections.has(name)) {
			throw new Error(`Invalid system prompt section name: ${name}`);
		}
	}

	const declaredTools = selectedTools.filter((name) => !hiddenTools.includes(name));
	const promptSections: Record<string, string> = {};
	if (customPrompt) {
		promptSections.preamble = customPrompt;
	} else {
		// An OAuth provider may put its own product line first; it names the connection, not this assistant.
		promptSections.preamble = `You are ${APP_TITLE}'s coding assistant, running in the ${APP_TITLE} harness on the model named below; a provider identity line before this text describes only the connection. Follow the active mode and the declared tools.`;
		if (declaredTools.length === 0) {
			promptSections.tools = "(none)\n\nNo direct tools are available. Answer from the supplied context.";
		} else {
			const tools = declaredTools.map((name) => {
				const snippet = toolSnippets[name];
				return snippet ? `- ${name}: ${snippet}` : `- ${name}`;
			});
			tools.push("Use the tool declarations for descriptions and exact parameters.");
			promptSections.tools = tools.join("\n");
		}
		promptSections.rules = buildRules(declaredTools, toolGuidelines, promptGuidelines);
		promptSections.docs = `Consult these resources only for questions about ${APP_TITLE} itself or changes to its harness.
README: ${getReadmePath()}
Guides: ${getDocsPath()} (extensions, themes, skills, prompt-templates, tui, keybindings, sdk, custom-provider, models, packages, environment-variables, mcp, codemode: scripts and non-LLM models)
Examples: ${getExamplesPath()}

Resolve docs/... and examples/... against their respective directories, not the working directory.
Before changing the harness, read the relevant guides and examples in full.`;
	}

	// Some models (Qwen4) reason far less on agent turns when the prompt does not name them.
	if (model) promptSections.model = renderModel(model);
	promptSections.cwd = cwd.replace(/\\/g, "/");
	if (environment) promptSections.environment = environment;
	for (const [name, content] of Object.entries(customSections)) {
		if (content) promptSections[name] = content;
	}
	// User and project text comes last: the harness rules come first, and sessions in different projects
	// share the longest possible cached prefix.
	if (appendSystemPrompt) promptSections.addendum = appendSystemPrompt;
	// A hidden reader is still reachable through another tool, so skills stay but the hint names no tool.
	const readers = ["read", "bash"] as const;
	const skillFileReadTool =
		readers.find((tool) => declaredTools.includes(tool)) ??
		(readers.some((tool) => selectedTools.includes(tool)) ? "indirect" : undefined);
	if (skillFileReadTool && skills.length > 0) {
		const skillsPrompt = formatSkillsForPrompt(skills, skillFileReadTool).trim();
		if (skillsPrompt) promptSections.skills = skillsPrompt;
	}
	if (contextFiles.length > 0) promptSections.project_context = renderProjectContext(contextFiles);

	const sections: SystemPromptSections = { preamble: promptSections.preamble };
	for (const [name, content] of Object.entries(promptSections)) {
		if (name !== "preamble") sections[name] = `<${name}>\n${content}\n</${name}>`;
	}
	return sections;
}

/**
 * The complete prompt state for `input`. A forced prompt is opaque and lives in `content`
 * with no sections; otherwise `content` is empty and the structured sections carry the prompt.
 */
export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined) return { content: input.forceSystemPrompt };
	return { content: "", sections: buildSystemPromptSections(input) };
}

/** Build the system prompt text, rendered exactly as the transcript's system message replays it. */
export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	return getSystemMessageText({ role: "system", ...buildSystemPromptState(input), timestamp: 0 });
}

/**
 * Diff the sections the model currently has (replayed from the transcript, so never null)
 * against the desired ones. Returns a `SystemMessage.sections` patch, or undefined when
 * nothing changed.
 */
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}
