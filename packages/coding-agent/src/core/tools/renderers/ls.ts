/**
 * Presentation for the ls tool.
 *
 * Renderers live apart from the implementation so a process that only displays tool output does not
 * load the execution path or its typebox parameter schema. `ls.ts` spreads these into its
 * definition, so the tool's public shape is unchanged.
 */

import { Text } from "@earendil-works/pi-tui";
import { keyHint } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../../extensions/types.ts";
import type { LsToolDetails } from "../ls.ts";
import { getTextOutput, renderToolPath, str, toolActivity } from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";
import { compactGroup, groupedSearch } from "./grouped-row.ts";

type LsArgs = { path?: string; limit?: number } | undefined;

/** The listed directory, without the verb; a grouped row leaves the limit to the expanded view. */
function formatLsTarget(args: LsArgs, theme: Theme, cwd: string, withLimit: boolean): string {
	const limit = args?.limit;
	let text = renderToolPath(str(args?.path), theme, cwd, { emptyFallback: "." });
	if (withLimit && limit !== undefined) {
		text += theme.fg("toolOutput", ` (limit ${limit})`);
	}
	return text;
}
function formatLsCall(args: LsArgs, theme: Theme, cwd: string): string {
	return `${theme.fg("toolTitle", theme.bold("ls"))} ${formatLsTarget(args, theme, cwd, true)}`;
}
function formatLsResult(
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: LsToolDetails;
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

	const entryLimit = result.details?.entryLimitReached;
	const truncation = result.details?.truncation;
	if (entryLimit || truncation?.truncated) {
		const warnings: string[] = [];
		if (entryLimit) warnings.push(`${entryLimit} entries limit`);
		if (truncation?.truncated) warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
		text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
	}
	return text;
}

export const lsRenderers: Pick<ToolDefinition<any, any>, "renderCall" | "renderResult"> = {
	renderCall(args, theme, context) {
		if (compactGroup(context)) return new Text("", 0, 0);
		const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		text.setText(toolActivity(context, theme) + formatLsCall(args as LsArgs, theme, context.cwd));
		return text;
	},
	renderResult(result, options, theme, context) {
		if (compactGroup(context)) {
			const details: LsToolDetails | undefined = result.details;
			return groupedSearch(
				"ls",
				formatLsTarget(context.args as LsArgs, theme, context.cwd, false),
				getTextOutput(result, context.showImages).trim(),
				!!(details?.entryLimitReached || details?.truncation?.truncated),
				theme,
			);
		}
		return new Text(formatLsResult(result, options, theme, context.showImages), 0, 0);
	},
};
