// Branch preferences are state entries, never instructions supplied by the model.

import { Guardian } from "../../governance/guardian.ts";
import { BuiltinPrompts, type ModelPrompt } from "../../prompts/loader.ts";
import type { NormalizedBuildSystemPromptOptions } from "../../prompts/system-prompt.ts";
import { goReaderNames } from "../../tools/ciel-readers.ts";
import type { SessionManager } from "../session-manager.ts";
import { PlanTracker, planSteps, planStepsEntry } from "./plan-mode.ts";

export type CielMode = "ask" | "plan" | "build";
// Stored entry types stay as recorded in existing sessions; only the prompt section tags are English.
export const modeEntry = "ciel-modo";
export const instructionsEntry = "ciel-instrucoes-do-modelo";
const modeSection = "ciel-mode";
const instructionsSection = "ciel-model-instructions";
const mapSection = "ciel-map";
export const modeLabels = { ask: "Análise", plan: "Planejamento", build: "Implementação" };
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
	...goReaderNames,
]);
export const listerNames = ["ls", "find", "grep"];
/** Direct slash commands that switch the mode: the same path as `/ciel modo <mode>`. */
export const modeCommands: ReadonlyMap<string, CielMode> = new Map([
	["analise", "ask"],
	["plan", "plan"],
	["build", "build"],
]);

// The labels shown by the interface also select the mode.
const modeAliases = new Map<string, CielMode>([
	["análise", "ask"],
	["analise", "ask"],
	["planejamento", "plan"],
	["implementação", "build"],
	["implementacao", "build"],
]);

function modelProfile(id: string): { family?: string; variant?: string; files: ModelPrompt[] } {
	const name = id
		.slice(id.lastIndexOf("/") + 1)
		.toLowerCase()
		.replace(/^(?:[a-z]+\.)?anthropic\.claude-/, "claude-");
	const family = /^(qwen|glm|deepseek|gpt|claude|kimi)(?=$|[\d.-])/.exec(name)?.[1];
	switch (family) {
		case "gpt":
		case "claude": {
			const variant = family === "gpt" && /[.-]astra(?:$|[.:-])/.test(name) ? "astra" : undefined;
			// Only the major version selects the profile, never a minor, release date or provider suffix.
			const major = /^(?:gpt|claude(?:-[a-z]+)?)[.-]?(\d{1,2})(?=$|[.:-])/.exec(name)?.[1];
			const useAstra = major ? Number(major) >= (family === "claude" ? 5 : 6) : variant === "astra";
			return { family, variant, files: useAstra ? ["models/gpt", "models/gpt-astra"] : [`models/${family}`] };
		}
		case "qwen":
		case "glm":
		case "deepseek":
			return { family, files: ["models/open-reasoning"] };
		default:
			return { family, files: [] };
	}
}

export class CielPreferences {
	mode: CielMode = "build";
	enabled = true;
	/** Planning always tracks the proposed steps; Implementação keeps them while executing an approved plan. */
	plan?: PlanTracker;
	/** Listers the current read-only mode activated; the return to Build deactivates them. */
	listers: string[] = [];
	private readonly prompts = new BuiltinPrompts();
	private manager?: SessionManager;
	guardian?: Guardian;

	beginRun(): void {
		this.prompts.beginRun();
		this.guardian = this.manager && new Guardian(this.manager);
	}

	status(model: string, customPrompt?: string, pending?: CielMode): string {
		const { family, files } = modelProfile(model);
		const plan = this.mode === "build" && this.plan && !this.plan.complete ? this.plan : undefined;
		const mode = `modo: ${modeLabels[this.mode]}${pending ? ` → ${modeLabels[pending]} (pendente)` : ""}${plan ? ` · plano ${plan.done.size}/${plan.steps.length}` : ""}`;
		if (!files.length) return mode;
		const profile =
			this.enabled && !customPrompt ? (files.includes("models/gpt-astra") ? "gpt-astra" : family) : "desativadas";
		return `${mode} · instruções: ${profile}`;
	}

	restore(manager: SessionManager): void {
		this.manager = manager;
		this.guardian = undefined;
		this.mode = "build";
		this.enabled = true;
		this.listers = [];
		this.plan = undefined;
		for (const entry of manager.getBranch()) {
			if (entry.type === "message" && entry.message.role === "assistant" && this.mode === "build")
				this.plan?.observe(entry.message);
			if (entry.type !== "custom") continue;
			const data = entry.data;
			// A damaged mode in the JSONL must not grant write access.
			if (entry.customType === modeEntry) {
				const mode = data && typeof data === "object" && "mode" in data && data.mode;
				this.mode = mode === "build" || mode === "plan" ? mode : "ask";
				// Entries of the former planning variant B ("planB" field, a stored format) restore without tracking.
				const legacy = data && typeof data === "object" && "planB" in data;
				const steps = planSteps(data && typeof data === "object" && "steps" in data && data.steps);
				this.plan = undefined;
				if (!legacy && this.mode === "plan") this.plan = new PlanTracker();
				else if (!legacy && this.mode === "build" && steps.length) this.plan = new PlanTracker(steps);
				const listers = data && typeof data === "object" && "listers" in data && data.listers;
				this.listers =
					this.mode !== "build" && Array.isArray(listers)
						? listerNames.filter((name) => listers.includes(name))
						: [];
			} else if (entry.customType === planStepsEntry && this.mode === "plan") {
				this.plan?.restoreSteps(data);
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
		requestMode: (mode: CielMode) => string,
		pending: CielMode | undefined,
		customPrompt?: string,
	): string {
		const [command, ...parts] = args.trim().toLowerCase().split(/\s+/);
		const value = parts.join(" ");
		if (command === "modo") {
			const mode = modeAliases.get(value) ?? value;
			if (mode && mode !== "status") {
				if (mode !== "ask" && mode !== "plan" && mode !== "build")
					throw new Error("Uso: /ciel modo analise|plan|build|status");
				return requestMode(mode);
			}
			return `Modo Ciel: ${modeLabels[this.mode]}${pending ? ` → ${modeLabels[pending]} (pendente até o fim da operação)` : ""}`;
		}
		if (command === "instrucoes" || command === "instruções") {
			if (value && value !== "status") {
				if (value !== "on" && value !== "off") throw new Error("Uso: /ciel instrucoes on|off|status");
				save(instructionsEntry, { enabled: value === "on" });
			}
			const { family, variant, files } = modelProfile(model);
			const active = this.enabled && !customPrompt ? files : [];
			return [
				`Instruções por modelo: ${this.enabled ? "ativadas" : "desativadas"}${customPrompt ? " · prompt personalizado" : ""}`,
				`Modelo: ${model || "não selecionado"} · Modo: ${modeLabels[this.mode]}`,
				`Família: ${family ?? "desconhecida"} · Variante: ${variant ?? "nenhuma"}`,
				`Perfis ativos: ${active.map((file) => `${file}.md`).join(", ") || "nenhum"}`,
			].join("\n");
		}
		return "Uso: /ciel modo analise|plan|build|status · instrucoes on|off|status · mudancas · trace · reabrir <id> · permissoes · revogar <id|todas>";
	}

	apply(options: NormalizedBuildSystemPromptOptions): void {
		const { sections, selectedTools, hiddenTools } = options;
		const declared = (name: string) => selectedTools.includes(name) && !hiddenTools.includes(name);
		if (!declared("codemode")) delete sections.codemode;
		if (!declared("codemode") && !declared("tool_search")) delete sections.mcp_servers;
		// Replace the previous mode explicitly, including when leaving a read-only mode.
		const mode = [
			`Current Ciel mode: ${modeLabels[this.mode]} (${this.mode}). This replaces earlier Ciel mode instructions.`,
		];
		if (this.mode === "build") {
			if (!options.customPrompt) mode.push(this.prompts.read("modes/build"));
			if (this.plan && !this.plan.complete) mode.push(this.prompts.read("modes/plan-execution"));
		} else {
			mode.push(
				this.prompts.read(this.mode === "ask" ? "modes/analysis" : "modes/plan"),
				this.prompts.read("modes/read-only"),
			);
		}
		sections[modeSection] = mode.join("\n\n");
		this.guardian?.apply(options, this.prompts);
		// Forced prompts are projected separately. Keep the recorded sections stable.
		if (options.customPrompt) {
			delete sections[instructionsSection];
			return;
		}
		const core = selectedTools.length ? [this.prompts.read("core/tool-policy")] : [];
		if (this.mode === "build") {
			core.push(this.prompts.read("policy/approvals"));
			if (declared("bash") && process.env.CIEL_PERMISSION_GATE === "1")
				core.push(this.prompts.read("policy/permission-gate"));
			if ((declared("write") || declared("edit")) && process.env.CIEL_PROTECTED_PATHS === "1")
				core.push(this.prompts.read("policy/protected-paths"));
		}
		core.push(this.prompts.read("core/delivery"), this.prompts.read("core/communication"));
		sections.ciel = core.join("\n\n");
		const { files } = modelProfile(options.model?.id ?? "");
		if (this.enabled && files.length) {
			sections[instructionsSection] = files.map((file) => this.prompts.read(file)).join("\n\n");
		} else {
			delete sections[instructionsSection];
		}
		const script = this.mode === "build" ? "codemode" : "ciel_consulta";
		const showScriptGuidance = declared(script) && process.env.CIEL_CODEMODE_PROMPT !== "0";
		if (this.mode === "build" && showScriptGuidance) {
			sections["ciel-codemode"] = this.prompts.read("tools/codemode");
		} else {
			delete sections["ciel-codemode"];
		}
		if (showScriptGuidance && selectedTools.includes("ciel_map")) {
			sections[mapSection] = this.prompts.read("tools/project-map").replace("{{script}}", script);
		} else {
			delete sections[mapSection];
		}
	}
}
