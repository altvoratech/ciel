import { Container, Text, Tree, type TreeRow, truncateToWidth } from "@earendil-works/pi-tui";
import { keyText } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ExtensionUIContext, ToolRenderContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session-manager.ts";
import { branchTasks, storedTasks, type Tasks, type Todos } from "../conversation.ts";
import { getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pending", in_progress: "In progress", completed: "Completed", blocked: "Blocked" };
const states = { pending: "pending", in_progress: "running", completed: "success", blocked: "warning" } as const;

function progress(tasks: Tasks): string {
	return `Tasks: ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}`;
}

/** Tree rows shared by the transcript list and the persistent todo dock above the editor. */
function taskRows(tasks: Tasks, limit = tasks.length, start = 0, withLabels = false): TreeRow[] {
	const visible = tasks.slice(start, start + limit);
	const rows: TreeRow[] = [];
	if (start > 0) rows.push({ text: `… ${start} earlier` });
	for (const task of visible) {
		rows.push({
			status: states[task.status],
			text: withLabels ? `${labels[task.status]} · ${task.content}` : task.content,
		});
	}
	const remaining = tasks.length - start - visible.length;
	if (remaining > 0) rows.push({ text: `… ${remaining} more ${remaining === 1 ? "task" : "tasks"}` });
	return rows;
}

export function formatTasks(tasks: Tasks): string {
	if (!tasks.length) return "No tasks on this branch.";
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
			: `${lines.slice(0, 6).join("\n")}\n${context.keyText("app.tools.expand")} to expand`;
	return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), 0, 0);
}

export function formatTodos(todos: Todos): string {
	if (!todos.length) return "No todos on this branch.";
	return [
		`Todos: ${todos.filter((t) => t.done).length}/${todos.length} completed`,
		...todos.map((t) => `[${t.done ? "x" : " "}] #${t.id}: ${t.text}`),
	].join("\n");
}

export function showTodos(ui: ExtensionUIContext, todos: Todos): Promise<void> {
	return ui.custom<void>((tui, theme, keys, done) => {
		let start = 0;
		const completed = todos.filter((t) => t.done).length;
		const pageSize = () => Math.max(1, tui.terminal.rows - 6);
		return {
			handleInput(data) {
				if (keys.matches(data, "tui.select.cancel")) return done();
				if (keys.matches(data, "tui.select.up")) start--;
				else if (keys.matches(data, "tui.select.down")) start++;
				else if (keys.matches(data, "tui.select.pageUp")) start -= pageSize();
				else if (keys.matches(data, "tui.select.pageDown")) start += pageSize();
				else return;
				tui.requestRender();
			},
			invalidate() {},
			render(width) {
				const size = pageSize();
				start = Math.max(0, Math.min(start, todos.length - size));
				const lines = [theme.fg("accent", `Pendências · ${completed}/${todos.length} concluídas`)];
				if (!todos.length) lines.push(theme.fg("dim", "Nenhuma pendência neste ramo."));
				for (const item of todos.slice(start, start + size)) {
					const mark = item.done ? theme.fg("success", "✓") : theme.fg("dim", "○");
					lines.push(
						`${mark} ${theme.fg("accent", `#${item.id}`)} ${theme.fg(item.done ? "dim" : "text", item.text)}`,
					);
				}
				const scroll =
					todos.length > size ? `${keyText("tui.select.up")}/${keyText("tui.select.down")} navegar · ` : "";
				lines.push(theme.fg("dim", `${scroll}${keyText("tui.select.cancel")} fechar`));
				return lines.map((line) => truncateToWidth(line, width));
			},
		};
	});
}

export const todoRenderers = renderers("Todo", (result, options, theme, context) =>
	textResult(getTextOutput(result, context.showImages), options.expanded, theme, context),
);

export const questionRenderers = renderers("Question", (result, options, theme, context) => {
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
		"answer" in details && typeof details.answer === "string" ? `Answer: ${details.answer}` : "Question skipped.";
	return textResult(`${details.question}\n${answer}`, options.expanded, theme, context);
});

export const taskRenderers = renderers("Tasks", (result, options, theme, context) => {
	const tasks = context.isError ? undefined : storedTasks(result.details);
	if (!tasks) return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
	if (!tasks.length) return new Text(theme.fg("toolOutput", formatTasks(tasks)), 0, 0);
	const limit = options.expanded ? tasks.length : 5;
	const panel = taskPanel(tasks, taskRows(tasks, limit, 0, true), theme, !options.expanded);
	if (tasks.length > limit)
		panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} to expand`), 0, 0));
	return panel;
});
