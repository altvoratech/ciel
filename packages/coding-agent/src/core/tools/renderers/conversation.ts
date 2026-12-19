import { Container, Text, Tree, type TreeRow, truncateToWidth } from "@earendil-works/pi-tui";
import { keyText } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ExtensionUIContext, ToolRenderContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session-manager.ts";
import { branchTasks, storedTasks, type Tasks } from "../conversation.ts";
import { getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pending", in_progress: "In progress", completed: "Completed", blocked: "Blocked" };
const states = { pending: "pending", in_progress: "running", completed: "success", blocked: "warning" } as const;

function progress(tasks: Tasks): string {
	return `Tasks: ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}`;
}

/** Tree rows shared by the transcript list, the `/tarefas` overlay and the persistent dock above the editor. */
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

function textResult(output: string, expanded: boolean, theme: Theme, context: ToolRenderContext<unknown, unknown>) {
	const lines = output.split("\n");
	const preview =
		expanded || lines.length <= 6
			? output
			: `${lines.slice(0, 6).join("\n")}\n${context.keyText("app.tools.expand")} to expand`;
	return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), 0, 0);
}

/** The `/tarefas` overlay: the branch's tasks as the Tree used in the transcript, scrolled by page. */
export function browseTasks(ui: ExtensionUIContext, manager: ReadonlySessionManager): Promise<void> {
	const tasks = branchTasks(manager);
	return ui.custom<void>((tui, theme, keys, done) => {
		let start = 0;
		// The header, the footer and the "earlier"/"more" rows stay outside the window.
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
				start = Math.max(0, Math.min(start, tasks.length - size));
				const body = tasks.length
					? taskPanel(tasks, taskRows(tasks, size, start, true), theme, true).render(width)
					: [theme.fg("dim", formatTasks(tasks))];
				const scroll =
					tasks.length > size ? `${keyText("tui.select.up")}/${keyText("tui.select.down")} navegar · ` : "";
				const lines = [...body, theme.fg("dim", `${scroll}${keyText("tui.select.cancel")} fechar`)];
				return lines.map((line) => truncateToWidth(line, width));
			},
		};
	});
}

/** The last choice of every question: it opens the inline editor or the free-text input. */
export const otherAnswer = "Escrever outra resposta";

// Arguments stream in partially and details come from stored sessions: read them as unknown.
function field(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null && key in value ? value[key as keyof typeof value] : undefined;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function askedLines(value: unknown, theme: Theme): string[] {
	const question = text(field(value, "question"));
	if (!question) return [];
	const id = text(field(value, "id"));
	const lines = [theme.fg("muted", id ? `${id}: ${question}` : question)];
	const options = field(value, "options");
	const labels = Array.isArray(options) ? options.flatMap((option) => text(field(option, "label")) ?? []) : [];
	if (labels.length) {
		if (field(value, "allowOther") !== false) labels.push(otherAnswer);
		lines.push(theme.fg("dim", `  Opções: ${labels.map((label, i) => `${i + 1}. ${label}`).join(", ")}`));
	}
	return lines;
}

/** `n. label` for a choice, `(escrita) text` for a written answer, undefined without an answer. */
export function answerLine(value: unknown): string | undefined {
	const answer = text(field(value, "answer"));
	if (answer === undefined) return undefined;
	if (field(value, "wasCustom") === true) return `(escrita) ${answer}`;
	const index = field(value, "index");
	return typeof index === "number" ? `${index}. ${answer}` : answer;
}

export const questionRenderers = {
	renderCall(args: unknown, theme, context) {
		const questions = field(args, "questions");
		const lines = Array.isArray(questions)
			? questions.flatMap((question) => askedLines(question, theme))
			: askedLines(args, theme);
		return new Text(
			toolActivity(context, theme) + [theme.fg("toolTitle", theme.bold("Pergunta")), ...lines].join("\n"),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const details = result.details;
		const answers = field(details, "answers");
		const cancelled = new Text(theme.fg("warning", "Cancelada"), 0, 0);
		if (!context.isError && Array.isArray(answers)) {
			if (answers.every((answer) => answerLine(answer) === undefined)) return cancelled;
			const lines = answers.map(
				(answer) => `${text(field(answer, "id")) ?? "?"}: ${answerLine(answer) ?? "Sem resposta"}`,
			);
			return new Text(theme.fg("toolOutput", lines.join("\n")), 0, 0);
		}
		const line = answerLine(details);
		if (!context.isError && field(details, "answered") === false) return cancelled;
		if (context.isError || line === undefined)
			return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
		return new Text(theme.fg("success", "✓ ") + theme.fg("accent", line), 0, 0);
	},
} satisfies ToolRenderers;

/** " 1/8 · Comparar": completed count and the first task in progress; empty while the arguments stream in. */
function taskCall(args: unknown): string {
	const tasks = field(args, "tasks");
	if (!Array.isArray(tasks) || !tasks.length) return "";
	const done = tasks.filter((task) => field(task, "status") === "completed").length;
	const active = text(
		field(
			tasks.find((task) => field(task, "status") === "in_progress"),
			"content",
		),
	)
		?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
		.trim();
	return ` ${done}/${tasks.length}${active ? ` · ${active}` : ""}`;
}

export const taskRenderers = {
	renderCall(args: unknown, theme, context) {
		return new Text(
			toolActivity(context, theme) + theme.fg("toolTitle", theme.bold("Tasks")) + theme.fg("muted", taskCall(args)),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const tasks = context.isError ? undefined : storedTasks(result.details);
		if (!tasks) return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
		if (!tasks.length) return new Text(theme.fg("toolOutput", formatTasks(tasks)), 0, 0);
		const limit = options.expanded ? tasks.length : 5;
		const panel = taskPanel(tasks, taskRows(tasks, limit, 0, true), theme, !options.expanded);
		if (tasks.length > limit)
			panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} to expand`), 0, 0));
		return panel;
	},
} satisfies ToolRenderers;
