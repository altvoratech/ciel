import { APP_NAME } from "../../config.ts";
import type { SourceInfo } from "../resources/source-info.ts";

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
	argumentChoices?: string[];
}

// Handled by the session, including during streaming. Never queue them as model input.
const sessionCommands: BuiltinSlashCommand[] = [
	{ name: "ask", description: "Analyze without making changes" },
	{ name: "plan", description: "Create a plan without making changes" },
	{ name: "build", description: "Implement and test changes" },
	{ name: "mode", description: "Show the current and pending modes" },
	{ name: "tasks", description: "Show tasks for this branch" },
	{
		name: "plans",
		description: "Manage saved plans",
		argumentHint: "[action]",
		argumentChoices: ["open", "save", "export", "status", "revise", "execute"],
	},
	{ name: "tools", description: "Select tools for this branch" },
	{
		name: "instructions",
		description: "Manage model instructions",
		argumentHint: "on|off|status",
		argumentChoices: ["on", "off", "status"],
	},
	{ name: "changes", description: "Show Git changes" },
	{ name: "permissions", description: "List active directory permissions" },
	{ name: "revoke", description: "Revoke directory permissions", argumentHint: "<id|all>" },
	{ name: "reopen", description: "Reopen a denied action for review", argumentHint: "<id>" },
	{ name: "trace", description: "Show run diagnostics" },
	{ name: "digest", description: "Save a session report with Markdown and JSON downloads" },
	{ name: "reload-runtime", description: "Reload session resources" },
];

export const sessionCommandNames: ReadonlySet<string> = new Set(sessionCommands.map(({ name }) => name));

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	...sessionCommands,
	{ name: "settings", description: "Open settings menu" },
	{ name: "model", description: "Select model (opens selector UI)", argumentHint: "<provider/model>" },
	{ name: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "thinking", description: "Set thinking level", argumentHint: "<level>" },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling" },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)" },
	{ name: "import", description: "Import a JSONL session, preserving its ID and working directory" },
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
	{ name: "quit", description: `Quit ${APP_NAME}` },
];
