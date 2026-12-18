// Both live updates and JSONL replay use the same per-task counters.
import { Text } from "@earendil-works/pi-tui";
import type { ToolRenderers } from "../../extensions/types.ts";
import { formatToolCallWithArgs, formatToolDuration, getTextOutput, toolActivity } from "../render-utils.ts";

const labels = new Map([
	["queued", "na fila"],
	["running", "em andamento"],
	["ok", "concluída"],
	["error", "erro"],
	["timeout", "prazo esgotado"],
	["cancelled", "cancelada"],
	["budget", "limite atingido"],
]);

function progress(details: unknown): string[] {
	if (!details || typeof details !== "object" || !("tasks" in details) || !Array.isArray(details.tasks)) return [];
	const tasks = details.tasks;
	const rows = tasks.flatMap((task, index) => {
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
		const marker = index === tasks.length - 1 ? "└─" : "├─";
		return [
			`   ${marker} ${index + 1}. ${labels.get(task.status) ?? "?"} · ${calls} · ${task.tokens} tokens${duration}`,
		];
	});
	if (!rows.length) return [];
	return [`Investigações: ${rows.length} em paralelo`, ...rows];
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
		const lines = progress(result.details);
		if (!lines.length || options.expanded) lines.push(answers(getTextOutput(result, false)));
		else if (!options.isPartial)
			lines.push(theme.fg("dim", `${context.keyText("app.tools.expand")} para ver as respostas`));
		return new Text(theme.fg(context.isError ? "error" : "toolOutput", lines.join("\n")), 0, 0);
	},
};
