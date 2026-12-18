import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionUIContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session-manager.ts";
import { branchTasks, storedTasks, type Tasks } from "../conversation.ts";
import { getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pendente", in_progress: "Em andamento", completed: "Concluída", blocked: "Bloqueada" };
const markers = { pending: "[ ]", in_progress: "[>]", completed: "[x]", blocked: "[!]" };

function progress(tasks: Tasks): string {
	return `Tarefas: ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}`;
}

/** Tree rows shared by the transcript list and the persistent todo dock above the editor. */
export function taskTree(tasks: Tasks, limit = tasks.length, start = 0, withLabels = false): string[] {
	const visible = tasks.slice(start, start + limit);
	const lines: string[] = [];
	if (start > 0) lines.push(`   … ${start} ${start === 1 ? "anterior" : "anteriores"}`);
	for (const [index, task] of visible.entries()) {
		const last = index === visible.length - 1 && start + visible.length >= tasks.length;
		const text = truncateToWidth(task.content, 76, "…");
		const row = withLabels ? `${labels[task.status]} · ${text}` : text;
		lines.push(`   ${last ? "└─" : "├─"} ${markers[task.status]} ${row}`);
	}
	const remaining = tasks.length - start - visible.length;
	if (remaining > 0) lines.push(`   … mais ${remaining} ${remaining === 1 ? "tarefa" : "tarefas"}`);
	return lines;
}

export function formatTasks(tasks: Tasks): string {
	if (!tasks.length) return "Nenhuma tarefa neste ramo.";
	return [progress(tasks), ...taskTree(tasks, Math.min(tasks.length, 30), 0, true)].join("\n");
}

export function showTasks(ui: ExtensionUIContext, manager: ReadonlySessionManager): void {
	const tasks = branchTasks(manager);
	const firstOpen = tasks.findIndex((task) => task.status !== "completed");
	// Keep finished plans in the transcript; only the live dock disappears once everything is done.
	if (firstOpen < 0) {
		ui.setWidget("ciel-tarefas", undefined);
		return;
	}
	const limit = 5;
	const maxStart = Math.max(0, tasks.length - limit);
	const start = Math.max(0, Math.min(firstOpen - 1, maxStart));
	ui.setWidget("ciel-tarefas", [progress(tasks), ...taskTree(tasks, limit, start)]);
}

function renderers(title: string, format: (details: unknown) => string | undefined): ToolRenderers {
	return {
		renderCall(_args, theme, context) {
			return new Text(toolActivity(context, theme) + theme.fg("toolTitle", theme.bold(title)), 0, 0);
		},
		renderResult(result, options, theme, context) {
			const output =
				(context.isError ? undefined : format(result.details)) ?? getTextOutput(result, context.showImages);
			const lines = output.split("\n");
			const preview =
				options.expanded || lines.length <= 6
					? output
					: `${lines.slice(0, 6).join("\n")}\n${context.keyText("app.tools.expand")} para ver tudo`;
			return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), 0, 0);
		},
	};
}

export const questionRenderers = renderers("Pergunta", (details) => {
	if (!details || typeof details !== "object" || !("question" in details) || typeof details.question !== "string")
		return undefined;
	const answer =
		"answer" in details && typeof details.answer === "string" ? `Resposta: ${details.answer}` : "Pergunta pulada.";
	return `${details.question}\n${answer}`;
});

export const taskRenderers = renderers("Tarefas", (details) => {
	const tasks = storedTasks(details);
	return tasks && formatTasks(tasks);
});
