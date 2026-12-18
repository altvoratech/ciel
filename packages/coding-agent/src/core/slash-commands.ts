import { APP_NAME } from "../config.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
}

const planActions = ["status", "executar", "off"] as const;
const planHint = planActions.join("|");

export function parsePlanCommand(text: string) {
	if (!/^\/plan(?:\s|$)/.test(text)) return undefined;
	const args = text.slice(5).trim();
	if (!args) return "toggle";
	const action = planActions.find((value) => value === args);
	if (!action) throw new Error(`Uso: /plan [${planHint}]`);
	return action;
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	{
		name: "ciel",
		description: "Modo, instruções, tarefas, mudanças Git, trace e aprovações",
		argumentHint: "modo|instrucoes|tarefas|mudancas|trace|reabrir",
	},
	{ name: "settings", description: "Open settings menu" },
	{ name: "model", description: "Select model (opens selector UI)", argumentHint: "<provider/model>" },
	{ name: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "thinking", description: "Set thinking level", argumentHint: "<level>" },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling" },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)" },
	{
		name: "digest",
		description: "Salvar o visualizador do ramo atual (export + camada digest, com botões de Markdown e JSON)",
	},
	{ name: "import", description: "Import a JSONL session, preserving its ID and working directory" },
	{
		name: "plano",
		description: "Abrir, salvar, exportar, revisar ou executar o plano",
		argumentHint: "salvar|exportar|revisar|executar",
	},
	{ name: "planos", description: "Listar os planos salvos do projeto" },
	{
		name: "plan",
		description: "Alternar o planejamento B ou acompanhar o plano",
		argumentHint: planHint,
	},
	{ name: "tools", description: "Selecionar as ferramentas do ramo atual" },
	{ name: "todos", description: "Mostrar as pendências do ramo atual" },
	{ name: "share", description: "Share session via a Radius artifact or a GitHub gist" },
	{ name: "bug", description: "Report a bug to the Pi developers", argumentHint: "<description>" },
	{ name: "copy", description: "Copy last agent message to clipboard" },
	{ name: "name", description: "Set session display name" },
	{ name: "session", description: "Show session info and stats" },
	{ name: "changelog", description: "Show changelog entries" },
	{ name: "hotkeys", description: "Show all keyboard shortcuts" },
	{ name: "fork", description: "Create a new fork from a previous user message" },
	{ name: "clone", description: "Duplicate the current session at the current position" },
	{ name: "trust", description: "Save project trust decision for future sessions" },
	{ name: "login", description: "Configure provider authentication", argumentHint: "<provider>" },
	{ name: "logout", description: "Remove provider authentication" },
	{ name: "new", description: "Start a new session" },
	{ name: "compact", description: "Manually compact the session context" },
	{ name: "resume", description: "Resume another session" },
	{ name: "reload", description: "Reload keybindings, extensions, skills, prompts, themes, and context files" },
	{ name: "reload-runtime", description: "Recarregar os recursos da sessão do Ciel" },
	{ name: "quit", description: `Quit ${APP_NAME}` },
];
