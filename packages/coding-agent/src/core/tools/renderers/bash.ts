/**
 * Presentation for the shell tools.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `bash.ts` spreads these into the shell
 * tool definition, so the tool's public shape is unchanged.
 */

import { type Component, Container, Text, TruncatedText } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import { VisualLinePreview } from "../../../modes/interactive/components/visual-truncate.ts";
import { highlightCode, theme } from "../../../modes/interactive/theme/theme.ts";
import type { BashRow } from "../../execution/bash-view.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { BashRenderState, BashToolDetails } from "../bash.ts";
import {
	formatToolDuration,
	getTextOutput,
	invalidArgText,
	startToolTimer,
	str,
	toolActivity,
	toolTimerText,
} from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";

const BASH_PREVIEW_LINES = 5;
export const BASH_UPDATE_THROTTLE_MS = 100;

function visibleCommand(text: string): string {
	return text.replace(/[^\S\n ]|[\p{Cf}\p{Cc}]/gu, (c) => (c === "\n" ? c : `\\u{${c.codePointAt(0)?.toString(16)}}`));
}

/** The command with shell syntax colors, one entry per source line. */
function highlightShell(text: string, prompt: string): string[] {
	return highlightCode(visibleCommand(text), prompt === "$" ? "bash" : "powershell");
}

function exitStatus(code: number | undefined): string {
	if (code === undefined) return "";
	return code === 0 ? theme.fg("success", "✓") : theme.fg("error", `exit ${code}`);
}

/**
 * One component per row. Collapsed, a row is one line cut to the terminal width; the last stage's status
 * and the time sit at the right edge, so a long command cannot push them out of view.
 */
function rowComponents(rows: BashRow[], expanded: boolean): Component[] {
	const components: Component[] = [];
	const hidden = expanded ? 0 : Math.max(0, rows.length - 10);
	if (hidden) components.push(new Text(theme.fg("muted", `… ${hidden} earlier`), 0, 0));
	for (const { condition, commands, result } of rows.slice(hidden)) {
		const codes = result.kind === "done" ? result.codes : [];
		const stages = commands.map((command, i) => {
			// Stages that ran show shell syntax colors; skipped ones stay dim.
			const label =
				result.kind === "done"
					? highlightShell(command, "$").join(expanded ? "\n" : theme.fg("dim", " ↵ "))
					: theme.fg("dim", expanded ? visibleCommand(command) : visibleCommand(command).replaceAll("\n", " ↵ "));
			const status = i < commands.length - 1 ? exitStatus(codes[i]) : "";
			return status ? `${label} ${status}` : label;
		});
		const line = (condition ? theme.fg("accent", `${condition} `) : "") + stages.join(theme.fg("accent", " → "));
		const status = exitStatus(codes.at(-1));
		const time =
			result.kind === "done"
				? result.ms < 1000
					? `${result.ms || "<1"} ms`
					: formatToolDuration(result.ms)
				: "skipped";
		const summary = `${status ? `${status}  ` : ""}${theme.fg("muted", time)}`;
		components.push(expanded ? new Text(`${line} ${summary}`, 0, 0) : new TruncatedText(line, 0, 0, summary));
	}
	return components;
}

function formatShellCall(args: { command?: string; timeout?: number } | undefined, prompt: string): string {
	const command = str(args?.command);
	const timeout = args?.timeout as number | undefined;
	const timeoutSuffix = timeout ? theme.fg("muted", ` (timeout ${timeout}s)`) : "";
	const commandDisplay =
		command === null
			? invalidArgText(theme)
			: command
				? highlightShell(command, prompt).join("\n")
				: theme.fg("toolOutput", "...");
	return `${theme.fg("toolTitle", theme.bold(prompt))} ${commandDisplay}${timeoutSuffix}`;
}
function rebuildBashResultRenderComponent(
	component: Container,
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: BashToolDetails;
	},
	options: ToolRenderResultOptions,
	showImages: boolean,
	timerText: string | undefined,
): void {
	component.clear();

	let output = getTextOutput(result as any, showImages).trim();
	const truncation = result.details?.truncation;
	const fullOutputPath = result.details?.fullOutputPath;
	const fullOutputError = result.details?.fullOutputError;
	// The model's footer names the file or why it could not be saved; the warning below says the same.
	const footerMarker = fullOutputPath ?? fullOutputError;
	if (!options.isPartial && truncation?.truncated && footerMarker && output.endsWith("]")) {
		const footerStart = output.lastIndexOf("\n\n[");
		if (footerStart !== -1 && output.slice(footerStart).includes(footerMarker)) {
			output = output.slice(0, footerStart).trimEnd();
		}
	}

	if (output) {
		const styledOutput = output
			.split("\n")
			.map((line) => theme.fg("toolOutput", line))
			.join("\n");

		if (options.expanded) {
			component.addChild(new Text(`\n${styledOutput}`, 0, 0));
		} else {
			component.addChild(
				new VisualLinePreview({
					text: styledOutput,
					maxVisualLines: BASH_PREVIEW_LINES,
					keep: "end",
					formatHint: (hidden) =>
						theme.fg("muted", `... (${hidden} earlier lines,`) +
						` ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
				}),
			);
		}
	}

	if (truncation?.truncated || fullOutputPath || fullOutputError) {
		const warnings: string[] = [];
		if (fullOutputPath) {
			warnings.push(`Full output: ${fullOutputPath}`);
		} else if (fullOutputError) {
			warnings.push(`Could not save the full output: ${fullOutputError}`);
		}
		if (truncation?.truncated) {
			if (truncation.truncatedBy === "lines") {
				warnings.push(`Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`);
			} else {
				warnings.push(
					`Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`,
				);
			}
		}
		component.addChild(new Text(`\n${theme.fg("warning", `[${warnings.join(". ")}]`)}`, 0, 0));
	}

	if (timerText) component.addChild(new Text(`\n${theme.fg("muted", timerText)}`, 0, 0));
}

/** Shell renderers are shared by bash and powershell, which differ only in the prompt they display. */
export function createShellRenderers(prompt: string): Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> {
	return {
		renderCall(args, _theme, context) {
			startToolTimer(context);
			const header = (context.lastComponent as Container | undefined) ?? new Container();
			context.state.header = header;
			const command = formatShellCall(args as Parameters<typeof formatShellCall>[0], prompt);
			header.clear();
			header.addChild(new Text(toolActivity(context, theme) + command, 0, 0));
			return header;
		},
		renderResult(result, options, _theme, context) {
			// Always settle the live timer. A recorded duration already appears in the header.
			const timer = toolTimerText(context, options.isPartial);
			const timerText = context.durationMs === undefined ? timer : undefined;
			const component = (context.lastComponent as Container | undefined) ?? new Container();
			rebuildBashResultRenderComponent(component, result, options, context.showImages, timerText);
			const details: BashToolDetails | undefined = result.details;
			const state: BashRenderState = context.state;
			if (prompt === "$" && state.header && details && (details.rows?.length || details.commandPrefix)) {
				const args = context.args as { command: string; timeout?: number };
				const command = details.commandPrefix ? `${details.commandPrefix}\n${args.command}` : args.command;
				const header = state.header;
				header.clear();
				if (!details.rows?.length) {
					header.addChild(
						new Text(toolActivity(context, theme) + formatShellCall({ ...args, command }, prompt), 0, 0),
					);
					component.invalidate();
					return component;
				}
				const timeout = args.timeout ? ` · timeout ${args.timeout}s` : "";
				const hint = options.expanded ? "" : ` · ${keyHint("app.tools.expand", "to expand")}`;
				header.addChild(new Text(`${toolActivity(context, theme)}${theme.bold("Bash")}${timeout}${hint}`, 0, 0));
				for (const row of rowComponents(details.rows, options.expanded)) header.addChild(row);
				if (options.expanded) {
					header.addChild(
						new Text(
							`${theme.fg("muted", "Original command")}\n${theme.fg("toolTitle", `$ ${visibleCommand(command)}`)}`,
							0,
							0,
						),
					);
				}
			}
			component.invalidate();
			return component;
		},
	};
}
