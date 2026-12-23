import { describe, expect, it, vi } from "vitest";
import { BuiltinPrompts, type ModelPrompt } from "../src/core/prompts/loader.ts";
import { normalizeBuildSystemPromptOptions } from "../src/core/prompts/system-prompt.ts";
import { type CielMode, CielPreferences } from "../src/core/session/modes/ciel-mode.ts";

const cases: [string, string, ModelPrompt[]][] = [
	["gpt-6-luna", "gpt", ["models/gpt", "models/gpt-astra"]],
	["gateway/openai/GPT-6.3-ASTRA-fast", "gpt-astra", ["models/gpt", "models/gpt-astra"]],
	["gpt-6-astra", "gpt-astra", ["models/gpt", "models/gpt-astra"]],
	["gpt-astra:fast", "gpt-astra", ["models/gpt", "models/gpt-astra"]],
	["gpt-6-astral", "gpt", ["models/gpt", "models/gpt-astra"]],
	["astra/gpt-6", "gpt", ["models/gpt", "models/gpt-astra"]],
	["gpt-5.5", "gpt", ["models/gpt"]],
	["gpt-5-astra", "gpt-astra", ["models/gpt"]],
	["~openai/gpt-sol-latest", "gpt", ["models/gpt"]],
	["~openai/gpt-astra-latest", "gpt-astra", ["models/gpt", "models/gpt-astra"]],
	["gpt-6.2-sol", "gpt", ["models/gpt", "models/gpt-astra"]],
	["gpt-10", "gpt", ["models/gpt", "models/gpt-astra"]],
	["anthropic/claude-opus-5-5", "claude", ["models/gpt", "models/gpt-astra"]],
	["claude-opus-4-8", "claude", ["models/claude"]],
	["claude-4.5-sonnet", "claude", ["models/claude"]],
	["claude-sonnet-4-5-20250929", "claude", ["models/claude"]],
	["claude-5", "claude", ["models/gpt", "models/gpt-astra"]],
	["claude-fable-5.2-fast", "claude", ["models/gpt", "models/gpt-astra"]],
	["claude-haiku-5-5", "claude", ["models/gpt", "models/gpt-astra"]],
	["us.anthropic.claude-sonnet-5-5", "claude", ["models/gpt", "models/gpt-astra"]],
	["claude-opus-6", "claude", ["models/gpt", "models/gpt-astra"]],
	["~anthropic/claude-opus-latest", "claude", ["models/claude"]],
	["qwen3.8-max", "qwen", ["models/open-reasoning"]],
	["claude-sonnet", "claude", ["models/claude"]],
	["qwen/qwen3.7-max", "qwen", ["models/open-reasoning"]],
	["gateway/glm-5", "glm", ["models/open-reasoning"]],
	["deepseek-v4", "deepseek", ["models/open-reasoning"]],
	["moonshotai/kimi-k2", "kimi", []],
	["gpt/other", "desconhecida", []],
	["not-gpt-astra", "desconhecida", []],
	["gptfake", "desconhecida", []],
	["", "desconhecida", []],
];
const prompts = new BuiltinPrompts();
const section = "ciel-model-instructions";
const modes: CielMode[] = ["ask", "plan", "build"];
for (const mode of modes) {
	describe(mode, () => {
		it.each(cases)("resolves %s consistently across prompt, command and footer", (id, label, files) => {
			const prefs = new CielPreferences();
			prefs.mode = mode;
			const options = normalizeBuildSystemPromptOptions({
				cwd: "/fixture",
				model: { id, name: id, provider: "fixture" },
				sections: { [section]: "previous" },
			});
			const save = vi.fn();
			for (const [enabled, custom] of [
				[true, false],
				[false, false],
				[true, true],
				[true, false],
			] as const) {
				prefs.enabled = enabled;
				options.customPrompt = custom ? "custom" : undefined;
				prefs.apply(options);
				if (!custom) {
					expect(options.sections.ciel).toContain("Stop when asked, in any language");
					expect(options.sections.ciel).toContain("Explain non-obvious decisions");
					expect(options.sections.ciel).not.toContain("trace a concrete case");
					expect(options.sections["ciel-mode"].includes("Do not run shell commands")).toBe(mode !== "build");
				}
				const active = enabled && !custom ? files : [];
				expect(options.sections[section]).toBe(
					active.length ? active.map((file) => prompts.read(file)).join("\n\n") : undefined,
				);
				const status = prefs.command("instrucoes status", id, save, vi.fn(), undefined, options.customPrompt);
				expect(status).toContain(
					`Família: ${label.split("-")[0]} · Variante: ${label === "gpt-astra" ? "astra" : "nenhuma"}`,
				);
				expect(status).toContain(`Perfis ativos: ${active.map((file) => `${file}.md`).join(", ") || "nenhum"}`);
				const footer = prefs.status(id, options.customPrompt);
				const profile = files.includes("models/gpt-astra") ? "gpt-astra" : label.split("-")[0];
				if (files.length) expect(footer).toContain(`instruções: ${active.length ? profile : "desativadas"}`);
				else expect(footer).not.toContain("instruções:");
			}
			expect(save).not.toHaveBeenCalled();
		});
	});
}
