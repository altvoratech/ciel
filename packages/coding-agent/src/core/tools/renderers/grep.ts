/**
 * Presentation for the grep tool.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `grep.ts` spreads these into its
 * definition, so the tool's public shape is unchanged.
 */

import { Text } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { GrepToolDetails } from "../grep.ts";
import { displayPath, getTextOutput, invalidArgText, str, toolActivity } from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";
import { compactGroup, groupedSearch } from "./grouped-row.ts";

type GrepArgs = { pattern: string; path?: string; glob?: string; limit?: number } | undefined;

/** What the call searched, without the verb; a grouped row leaves the limit to the expanded view. */
function formatGrepTarget(args: GrepArgs, theme: Theme, cwd: string, withLimit: boolean): string {
	const pattern = str(args?.pattern);
	const rawPath = str(args?.path);
	const path = rawPath !== null ? displayPath(rawPath || ".", cwd) : null;
	const glob = str(args?.glob);
	const limit = args?.limit;
	const invalidArg = invalidArgText(theme);
	let text =
		(pattern === null ? invalidArg : theme.fg("accent", `/${pattern || ""}/`)) +
		theme.fg("toolOutput", ` in ${path === null ? invalidArg : path}`);
	if (glob) text += theme.fg("toolOutput", ` (${glob})`);
	if (withLimit && limit !== undefined) text += theme.fg("toolOutput", ` limit ${limit}`);
	return text;
}
function formatGrepCall(args: GrepArgs, theme: Theme, cwd: string): string {
	return `${theme.fg("toolTitle", theme.bold("grep"))} ${formatGrepTarget(args, theme, cwd, true)}`;
}
function formatGrepResult(
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: GrepToolDetails;
	},
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
): string {
	const output = getTextOutput(result, showImages).trim();
	let text = "";
	if (output) {
		const lines = output.split("\n");
		const maxLines = options.expanded ? lines.length : 15;
		const displayLines = lines.slice(0, maxLines);
		const remaining = lines.length - maxLines;
		text += `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
		if (remaining > 0) {
			text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
		}
	}

	const matchLimit = result.details?.matchLimitReached;
	const truncation = result.details?.truncation;
	const linesTruncated = result.details?.linesTruncated;
	if (matchLimit || truncation?.truncated || linesTruncated) {
		const warnings: string[] = [];
		if (matchLimit) warnings.push(`${matchLimit} matches limit`);
		if (truncation?.truncated) warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
		if (linesTruncated) warnings.push("some lines truncated");
		text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
	}
	return text;
}

export const grepRenderers: Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> = {
	renderCall(args, theme, context) {
		if (compactGroup(context)) return new Text("", 0, 0);
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		text.setText(toolActivity(context, theme) + formatGrepCall(args as GrepArgs, theme, context.cwd));
		return text;
	},
	renderResult(result, options, theme, context) {
		if (compactGroup(context)) {
			const details: GrepToolDetails | undefined = result.details;
			return groupedSearch(
				"grep",
				formatGrepTarget(context.args as GrepArgs, theme, context.cwd, false),
				getTextOutput(result, context.showImages).trim(),
				!!(details?.matchLimitReached || details?.linesTruncated || details?.truncation?.truncated),
				theme,
			);
		}
		return new Text(formatGrepResult(result, options, theme, context.showImages), 0, 0);
	},
};
