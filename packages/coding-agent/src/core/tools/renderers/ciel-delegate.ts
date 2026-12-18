// Both live updates and JSONL replay use the same per-task counters.
import { Container, Markdown, Text, Tree, type TreeRow, type TreeStatus } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ToolRenderers } from "../../extensions/types.ts";
import { formatToolCallWithArgs, formatToolDuration, getTextOutput, toolActivity } from "../render-utils.ts";

const states = new Map<string, [string, TreeStatus]>([
	["queued", ["queued", "pending"]],
	["running", ["running", "running"]],
	["ok", ["done", "success"]],
	["error", ["error", "error"]],
	["timeout", ["timed out", "error"]],
	["cancelled", ["cancelled", "cancelled"]],
	["budget", ["limit reached", "warning"]],
]);

function progress(details: unknown, expanded = false): TreeRow[] {
	if (!details || typeof details !== "object" || !("tasks" in details) || !Array.isArray(details.tasks)) return [];
	const tasks = details.tasks;
	return tasks.flatMap((task, index) => {
		if (
			!task ||
			typeof task.status !== "string" ||
			typeof task.calls !== "number" ||
			typeof task.tokens !== "number" ||
			typeof task.durationMs !== "number"
		)
			return [];
		const duration = task.durationMs ? ` · ${formatToolDuration(task.durationMs)}` : "";
		const calls = task.calls === 1 ? "1 call" : `${task.calls} calls`;
		const [label, status] = states.get(task.status) ?? ["?", "warning"];
		const agent = typeof task.agent === "string" ? `${task.agent.replace(/[\p{Cc}\p{Cf}]/gu, " ")} · ` : "";
		const usage = agent && typeof task.cost === "number" ? ` · ${task.turns} turns · $${task.cost.toFixed(4)}` : "";
		const tools = Array.isArray(task.tools)
			? task.tools
					.slice(expanded ? 0 : -5)
					.filter((t: unknown) => typeof t === "string")
					.join(", ")
			: "";
		return [
			{
				status,
				text: `${index + 1}. ${agent}${label} · ${calls} · ${task.tokens} tokens${usage}${duration}${tools ? ` · ${tools}` : ""}`,
			},
		];
	});
}

function answers(output: string): string {
	// The stored result can be an error or an older tool with a different format.
	try {
		const rows: unknown = JSON.parse(output);
		if (Array.isArray(rows) && rows.every((row) => typeof row?.answer === "string")) {
			return rows
				.map(
					(row, index) =>
						`${index + 1}. ${row.answer.replace(/[\p{Cc}\p{Cf}]/gu, (c: string) => (c === "\n" ? "\n   " : " "))}`,
				)
				.join("\n");
		}
	} catch {
		return output;
	}
	return output;
}

export const subagentRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		return new Text(
			toolActivity(context, theme) +
				formatToolCallWithArgs("Subagents", context.expanded ? args : {}, theme, context.expanded),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const panel = new Container();
		const rows = progress(result.details, options.expanded);
		if (rows.length) panel.addChild(new Tree(rows, getTreeTheme(theme)));
		if (!rows.length || options.expanded)
			panel.addChild(new Markdown(answers(getTextOutput(result, false)), 0, 0, getMarkdownTheme()));
		else if (!options.isPartial)
			panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} to expand`), 0, 0));
		return panel;
	},
};

export const delegateRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		return new Text(
			toolActivity(context, theme) +
				formatToolCallWithArgs("Investigations", context.expanded ? args : {}, theme, context.expanded),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const rows = progress(result.details);
		const panel = new Container();
		const color = context.isError ? "error" : "toolOutput";
		if (rows.length) {
			panel.addChild(new Text(theme.fg(color, `Investigations: ${rows.length} in parallel`), 0, 0));
			panel.addChild(new Tree(rows, getTreeTheme(theme)));
		}
		if (!rows.length || options.expanded)
			panel.addChild(new Text(theme.fg(color, answers(getTextOutput(result, false))), 0, 0));
		else if (!options.isPartial)
			panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} to expand`), 0, 0));
		return panel;
	},
};
