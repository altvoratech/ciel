/**
 * Presentation for the shell tools.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `bash.ts` spreads these into the shell
 * tool definition, so the tool's public shape is unchanged.
 */

import { Container, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import { VisualLinePreview } from "../../../modes/interactive/components/visual-truncate.ts";
import { theme } from "../../../modes/interactive/theme/theme.ts";
import type { BashRow } from "../../bash-view.ts";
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

function renderRows(rows: BashRow[], expanded: boolean): string {
	const lines: string[] = [];
	const hidden = expanded ? 0 : Math.max(0, rows.length - 10);
	if (hidden) lines.push(theme.fg("muted", `… ${hidden} anteriores`));
	for (const { condition, commands, result } of rows.slice(hidden)) {
		const stages = commands.map((command, i) => {
			const code = result.kind === "done" ? result.codes[i] : undefined;
			const text = visibleCommand(command);
			const label = expanded ? text : truncateToWidth(text.replaceAll("\n", " ↵ "), 100, "…");
			const status =
				code === undefined ? "" : code === 0 ? theme.fg("success", " ✓") : theme.fg("error", ` saída ${code}`);
			return theme.fg(code === undefined ? "dim" : "toolTitle", label) + status;
		});
		const time =
			result.kind === "done"
				? `  ${result.ms < 1000 ? `${result.ms || "<1"} ms` : formatToolDuration(result.ms)}`
				: "  não executado";
		lines.push(
			(condition ? theme.fg("accent", `${condition} `) : "") +
				stages.join(theme.fg("accent", " → ")) +
				theme.fg("muted", time),
		);
	}
	return lines.join("\n");
}

function formatShellCall(args: { command?: string; timeout?: number } | undefined, prompt: string): string {
	const command = str(args?.command);
	const timeout = args?.timeout as number | undefined;
	const timeoutSuffix = timeout ? theme.fg("muted", ` (timeout ${timeout}s)`) : "";
	const commandDisplay =
		command === null ? invalidArgText(theme) : command ? visibleCommand(command) : theme.fg("toolOutput", "...");
	return theme.fg("toolTitle", theme.bold(`${prompt} ${commandDisplay}`)) + timeoutSuffix;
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
			component.addChild(new Spacer(1));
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
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			context.state.header = text;
			const command = formatShellCall(args as Parameters<typeof formatShellCall>[0], prompt);
			text.setText(toolActivity(context, theme) + command);
			return text;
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
				if (!details.rows?.length) {
					state.header.setText(toolActivity(context, theme) + formatShellCall({ ...args, command }, prompt));
					component.invalidate();
					return component;
				}
				const timeout = args.timeout ? ` · timeout ${args.timeout}s` : "";
				const original = options.expanded
					? `\n${theme.fg("muted", "Bash original")}\n${theme.fg("toolTitle", `$ ${visibleCommand(command)}`)}`
					: "";
				const hint = options.expanded ? "" : ` · ${keyHint("app.tools.expand", "ver original")}`;
				state.header.setText(
					`${toolActivity(context, theme)}${theme.bold("Bash")}${timeout}${hint}\n${renderRows(details.rows, options.expanded)}${original}`,
				);
			}
			component.invalidate();
			return component;
		},
	};
}
