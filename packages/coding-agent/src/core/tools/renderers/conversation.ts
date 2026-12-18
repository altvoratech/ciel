import { Container, Text, Tree, type TreeRow } from "@earendil-works/pi-tui";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ExtensionUIContext, ToolRenderContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session-manager.ts";
import { branchTasks, storedTasks, type Tasks } from "../conversation.ts";
import { getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pendente", in_progress: "Em andamento", completed: "Concluída", blocked: "Bloqueada" };
const states = { pending: "pending", in_progress: "running", completed: "success", blocked: "warning" } as const;

function progress(tasks: Tasks): string {
	return `Tarefas: ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}`;
}

/** Tree rows shared by the transcript list and the persistent todo dock above the editor. */
function taskRows(tasks: Tasks, limit = tasks.length, start = 0, withLabels = false): TreeRow[] {
	const visible = tasks.slice(start, start + limit);
	const rows: TreeRow[] = [];
	if (start > 0) rows.push({ text: `… ${start} ${start === 1 ? "anterior" : "anteriores"}` });
	for (const task of visible) {
		rows.push({
			status: states[task.status],
			text: withLabels ? `${labels[task.status]} · ${task.content}` : task.content,
		});
	}
	const remaining = tasks.length - start - visible.length;
	if (remaining > 0) rows.push({ text: `… mais ${remaining} ${remaining === 1 ? "tarefa" : "tarefas"}` });
	return rows;
}

export function formatTasks(tasks: Tasks): string {
	if (!tasks.length) return "Nenhuma tarefa neste ramo.";
	return [progress(tasks), ...new Tree(taskRows(tasks, tasks.length, 0, true)).render(Infinity)].join("\n");
}

function taskPanel(tasks: Tasks, rows: TreeRow[], theme: Theme, compact: boolean): Container {
	const panel = new Container();
	panel.addChild(new Text(theme.fg("toolTitle", progress(tasks)), 0, 0));
	panel.addChild(new Tree(rows, getTreeTheme(theme), compact));
	return panel;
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
	ui.setWidget("ciel-tarefas", (_tui, theme) => taskPanel(tasks, taskRows(tasks, limit, start), theme, true));
}

function renderers(title: string, format: NonNullable<ToolRenderers["renderResult"]>): ToolRenderers {
	return {
		renderCall(_args, theme, context) {
			return new Text(toolActivity(context, theme) + theme.fg("toolTitle", theme.bold(title)), 0, 0);
		},
		renderResult: format,
	};
}

function textResult(output: string, expanded: boolean, theme: Theme, context: ToolRenderContext<unknown, unknown>) {
	const lines = output.split("\n");
	const preview =
		expanded || lines.length <= 6
			? output
			: `${lines.slice(0, 6).join("\n")}\n${context.keyText("app.tools.expand")} para ver tudo`;
	return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), 0, 0);
}

export const questionRenderers = renderers("Pergunta", (result, options, theme, context) => {
	const details = result.details;
	if (
		context.isError ||
		!details ||
		typeof details !== "object" ||
		!("question" in details) ||
		typeof details.question !== "string"
	)
		return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
	const answer =
		"answer" in details && typeof details.answer === "string" ? `Resposta: ${details.answer}` : "Pergunta pulada.";
	return textResult(`${details.question}\n${answer}`, options.expanded, theme, context);
});

export const taskRenderers = renderers("Tarefas", (result, options, theme, context) => {
	const tasks = context.isError ? undefined : storedTasks(result.details);
	if (!tasks) return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
	if (!tasks.length) return new Text(theme.fg("toolOutput", formatTasks(tasks)), 0, 0);
	const limit = options.expanded ? tasks.length : 5;
	const panel = taskPanel(tasks, taskRows(tasks, limit, 0, true), theme, !options.expanded);
	if (tasks.length > limit)
		panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} para ver tudo`), 0, 0));
	return panel;
});
