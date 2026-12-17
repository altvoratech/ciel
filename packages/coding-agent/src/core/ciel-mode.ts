// Branch preferences are state entries, never instructions supplied by the model.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDocsPath } from "../config.ts";
import type { SessionManager } from "./session-manager.ts";
import type { NormalizedBuildSystemPromptOptions } from "./system-prompt.ts";

export type CielMode = "ask" | "plan" | "build";
export const modeEntry = "ciel-modo";
export const instructionsEntry = "ciel-instrucoes-do-modelo";
export const modeLabels = { ask: "Análise", plan: "Plan", build: "Build" };
export const readerNames = new Set([
	"read",
	"ls",
	"find",
	"grep",
	"ciel_map",
	"ciel_consulta",
	"ciel_skill_search",
	"ask_question",
	"tasklist",
]);
export const listerNames = ["ls", "find", "grep"];

function familyOf(id: string) {
	return /(?:^|\/)(qwen|glm|deepseek|gpt|claude)(?=$|[\d.-])/i.exec(id)?.[1].toLowerCase();
}

export class CielPreferences {
	mode: CielMode = "build";
	enabled = true;
	/** Listers the current read-only mode activated; the return to Build deactivates them. */
	listers: string[] = [];
	private readonly profiles = new Map<string, string>();

	beginRun(): void {
		// Editing a profile takes effect on the next request, not halfway through a tool loop.
		this.profiles.clear();
	}

	private instructions(file: string): string {
		const cached = this.profiles.get(file);
		if (cached !== undefined) return cached;
		let text: string;
		try {
			text = readFileSync(join(getDocsPath(), "ciel", `${file}.md`), "utf8").trim();
		} catch {
			// An incomplete checkout can still enforce the mode and report missing tools.
			text = "";
		}
		this.profiles.set(file, text);
		return text;
	}

	status(model: string, customPrompt?: string): string {
		const family = familyOf(model);
		const mode = `modo: ${modeLabels[this.mode]}`;
		if (!family) return mode;
		const profile = this.enabled && !customPrompt ? family : "off";
		return `${mode} · instruções: ${profile}`;
	}

	restore(manager: SessionManager): void {
		this.mode = "build";
		this.enabled = true;
		this.listers = [];
		for (const entry of manager.getBranch()) {
			if (entry.type !== "custom") continue;
			const data = entry.data;
			// A damaged mode in the JSONL must not grant write access.
			if (entry.customType === modeEntry) {
				const mode = data && typeof data === "object" && "mode" in data && data.mode;
				this.mode = mode === "build" || mode === "plan" ? mode : "ask";
				const listers = data && typeof data === "object" && "listers" in data && data.listers;
				this.listers =
					this.mode !== "build" && Array.isArray(listers)
						? listerNames.filter((name) => listers.includes(name))
						: [];
			} else if (
				entry.customType === instructionsEntry &&
				data &&
				typeof data === "object" &&
				"enabled" in data &&
				typeof data.enabled === "boolean"
			) {
				this.enabled = data.enabled;
			}
		}
	}

	command(
		args: string,
		model: string,
		save: (type: string, data: object) => void,
		activeTools: readonly string[],
	): string {
		const [command, ...parts] = args.trim().toLowerCase().split(/\s+/);
		const value = parts.join(" ");
		if (command === "modo") {
			const mode = value === "análise" || value === "analise" ? "ask" : value;
			if (mode && mode !== "status") {
				if (mode !== "ask" && mode !== "plan" && mode !== "build")
					throw new Error("Uso: /ciel modo analise|plan|build|status");
				// Record which listers the mode adds, so a resumed session still removes only those.
				const listers =
					this.mode === "build" ? listerNames.filter((name) => !activeTools.includes(name)) : this.listers;
				save(modeEntry, mode === "build" ? { mode } : { mode, listers });
			}
			return `Modo Ciel: ${modeLabels[this.mode]}`;
		}
		if (command === "instrucoes" || command === "instruções") {
			if (value && value !== "status") {
				if (value !== "on" && value !== "off") throw new Error("Uso: /ciel instrucoes on|off|status");
				save(instructionsEntry, { enabled: value === "on" });
			}
			return `Instruções por modelo: ${this.enabled ? "ON" : "OFF"} · ${familyOf(model) ?? "sem perfil específico"}`;
		}
		return "Uso: /ciel modo analise|plan|build|status · instrucoes on|off|status · tarefas · mudancas · reabrir <id>";
	}

	apply(options: NormalizedBuildSystemPromptOptions): void {
		const { sections, selectedTools } = options;
		if (this.mode !== "build") {
			delete sections.codemode;
			delete sections["ciel-codemode"];
			sections[modeEntry] =
				this.mode === "ask"
					? "Read-only analysis. Trace the relevant behavior, cite evidence and explain the impact and uncertainties. No shell, writes or implementation, even through another tool."
					: "Read-only planning. Investigate and deliver an actionable plan in the conversation: affected files, dependencies, risks and verification steps. No shell or writes. Leave implementation to Build mode.";
		}
		// Forced prompts are projected separately. Keep the recorded sections stable.
		if (options.customPrompt) return;
		sections.ciel = this.instructions("append");
		if (this.mode === "build") {
			sections.ciel = [sections.ciel, this.instructions("build")].filter(Boolean).join("\n\n");
		}
		const family = familyOf(options.model?.id ?? "");
		if (this.enabled && family) {
			sections[instructionsEntry] = this.instructions(
				family === "gpt" || family === "claude" ? family : "raciocinio-aberto",
			);
		} else {
			delete sections[instructionsEntry];
		}
		const script = this.mode === "build" ? "codemode" : "ciel_consulta";
		const showScriptGuidance =
			selectedTools.includes(script) &&
			!options.hiddenTools.includes(script) &&
			process.env.CIEL_CODEMODE_PROMPT !== "0";
		if (this.mode === "build" && showScriptGuidance) {
			sections["ciel-codemode"] = this.instructions("codemode");
		} else {
			delete sections["ciel-codemode"];
		}
		if (showScriptGuidance && selectedTools.includes("ciel_map")) {
			sections["ciel-mapa"] =
				`Para comparar consumidores em ${script}, o mapa pode indicar quais arquivos examinar. Exemplo: ` +
				'`const { items, nextOffset } = JSON.parse(await tools.ciel_map({ i: "Localizando consumidores", action: "impact", path: "src/lib.ts" }))`. ' +
				"Adapte o caminho ao projeto. Se houver mais páginas, passe `nextOffset` como `offset`.";
		} else {
			delete sections["ciel-mapa"];
		}
	}
}
