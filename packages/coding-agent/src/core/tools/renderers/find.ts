/**
 * Presentation for the find tool.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `find.ts` spreads these into its
 * definition, so the tool's public shape is unchanged.
 */

import { Text } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { FindToolDetails } from "../find.ts";
import { displayPath, getTextOutput, invalidArgText, str, toolActivity } from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";
import { compactGroup, groupedSearch } from "./grouped-row.ts";

type FindArgs = { pattern: string; path?: string; limit?: number } | undefined;

/** What the call looked for, without the verb; a grouped row leaves the limit to the expanded view. */
function formatFindTarget(args: FindArgs, theme: Theme, cwd: string, withLimit: boolean): string {
	const pattern = str(args?.pattern);
	const rawPath = str(args?.path);
	const path = rawPath !== null ? displayPath(rawPath || ".", cwd) : null;
	const limit = args?.limit;
	const invalidArg = invalidArgText(theme);
	let text =
		(pattern === null ? invalidArg : theme.fg("accent", pattern || "")) +
		theme.fg("toolOutput", ` in ${path === null ? invalidArg : path}`);
	if (withLimit && limit !== undefined) {
		text += theme.fg("toolOutput", ` (limit ${limit})`);
	}
	return text;
}
function formatFindCall(args: FindArgs, theme: Theme, cwd: string): string {
	return `${theme.fg("toolTitle", theme.bold("find"))} ${formatFindTarget(args, theme, cwd, true)}`;
}
function formatFindResult(
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: FindToolDetails;
	},
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
): string {
	const output = getTextOutput(result, showImages).trim();
	let text = "";
	if (output) {
		const lines = output.split("\n");
		const maxLines = options.expanded ? lines.length : 20;
		const displayLines = lines.slice(0, maxLines);
		const remaining = lines.length - maxLines;
		text += `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
		if (remaining > 0) {
			text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
		}
	}

	const resultLimit = result.details?.resultLimitReached;
	const truncation = result.details?.truncation;
	if (resultLimit || truncation?.truncated) {
		const warnings: string[] = [];
		if (resultLimit) warnings.push(`${resultLimit} results limit`);
		if (truncation?.truncated) warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
		text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
	}
	return text;
}

export const findRenderers: Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> = {
	renderCall(args, theme, context) {
		if (compactGroup(context)) return new Text("", 0, 0);
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		text.setText(toolActivity(context, theme) + formatFindCall(args as FindArgs, theme, context.cwd));
		return text;
	},
	renderResult(result, options, theme, context) {
		if (compactGroup(context)) {
			const details: FindToolDetails | undefined = result.details;
			return groupedSearch(
				"find",
				formatFindTarget(context.args as FindArgs, theme, context.cwd, false),
				details?.empty ? "" : getTextOutput(result, context.showImages).trim(),
				!!(details?.resultLimitReached || details?.truncation?.truncated),
				theme,
			);
		}
		return new Text(formatFindResult(result, options, theme, context.showImages), 0, 0);
	},
};
