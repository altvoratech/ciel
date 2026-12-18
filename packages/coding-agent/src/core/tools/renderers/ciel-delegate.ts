// Both live updates and JSONL replay use the same per-task counters.
import { Container, Text, Tree, type TreeRow, type TreeStatus } from "@earendil-works/pi-tui";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ToolRenderers } from "../../extensions/types.ts";
import { formatToolCallWithArgs, formatToolDuration, getTextOutput, toolActivity } from "../render-utils.ts";

const states = new Map<string, [string, TreeStatus]>([
	["queued", ["na fila", "pending"]],
	["running", ["em andamento", "running"]],
	["ok", ["concluída", "success"]],
	["error", ["erro", "error"]],
	["timeout", ["prazo esgotado", "error"]],
	["cancelled", ["cancelada", "cancelled"]],
	["budget", ["limite atingido", "warning"]],
]);

function progress(details: unknown): TreeRow[] {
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
		const calls = task.calls === 1 ? "1 chamada" : `${task.calls} chamadas`;
		const [label, status] = states.get(task.status) ?? ["?", "warning"];
		return [{ status, text: `${index + 1}. ${label} · ${calls} · ${task.tokens} tokens${duration}` }];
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

export const delegateRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		return new Text(
			toolActivity(context, theme) +
				formatToolCallWithArgs("Investigações", context.expanded ? args : {}, theme, context.expanded),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const rows = progress(result.details);
		const panel = new Container();
		const color = context.isError ? "error" : "toolOutput";
		if (rows.length) {
			panel.addChild(new Text(theme.fg(color, `Investigações: ${rows.length} em paralelo`), 0, 0));
			panel.addChild(new Tree(rows, getTreeTheme(theme)));
		}
		if (!rows.length || options.expanded)
			panel.addChild(new Text(theme.fg(color, answers(getTextOutput(result, false))), 0, 0));
		else if (!options.isPartial)
			panel.addChild(
				new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} para ver as respostas`), 0, 0),
			);
		return panel;
	},
};
