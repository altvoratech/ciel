import { TruncatedText, unicodeTreeSymbols } from "@earendil-works/pi-tui";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import type { ToolRenderContext } from "../../extensions/types.ts";

type GroupedVerb = "read" | "ls" | "grep" | "find";

/** Wide enough for the longest verb, so the targets of consecutive rows start in one column. */
const VERB_WIDTH = 4;

const emptyOutput = {
	grep: "No matches found",
	find: "No files found matching pattern",
	ls: "(empty directory)",
};

/** A finished, successful call inside a collapsed group draws one row instead of its full output. */
export function compactGroup(context: ToolRenderContext<unknown, unknown>): boolean {
	return !!context.grouped && !context.expanded && !context.isPartial && !context.isError;
}

/** The left side of a row: `✓ verb target`. */
export function groupedLabel(verb: GroupedVerb, target: string, theme: Theme): string {
	const marker = theme.fg("success", unicodeTreeSymbols.status.success);
	return `${marker} ${theme.fg("muted", verb.padEnd(VERB_WIDTH))} ${target}`;
}

/** The label with a short summary at the right edge, on one line. */
export function groupedRow(verb: GroupedVerb, target: string, summary: string, theme: Theme): TruncatedText {
	return new TruncatedText(groupedLabel(verb, target, theme), 0, 0, summary);
}

/** A listing or search row: how many lines or items came back, or a warning when a limit cut them. */
export function groupedSearch(
	verb: "grep" | "find" | "ls",
	target: string,
	output: string,
	limited: boolean,
	theme: Theme,
): TruncatedText {
	// Limit notices are part of the returned text, not search hits.
	if (limited) return groupedRow(verb, target, theme.fg("warning", "partial result"), theme);
	const count = !output || output === emptyOutput[verb] ? 0 : output.split("\n").length;
	const unit = verb === "grep" ? (count === 1 ? "line" : "lines") : count === 1 ? "item" : "items";
	return groupedRow(verb, target, theme.fg("muted", `${count} ${unit}`), theme);
}
