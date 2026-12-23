import { Text, Tree, type TreeRow, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { keyText } from "../../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ExtensionUIContext, ToolRenderContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session/session-manager.ts";
import {
	branchSnapshot,
	choiceLabel,
	orderedChoices,
	storedTasks,
	type TaskSnapshot,
	type Tasks,
} from "../conversation.ts";
import { formatToolDuration, getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pendente", in_progress: "Em andamento", completed: "Concluída", blocked: "Bloqueada" };
const states = { pending: "pending", in_progress: "running", completed: "success", blocked: "warning" } as const;

function progress(tasks: Tasks): string {
	const blocked = tasks.filter((task) => task.status === "blocked").length;
	const count = blocked ? ` · ${blocked} ${blocked === 1 ? "bloqueada" : "bloqueadas"}` : "";
	return `Tarefas ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}${count}`;
}

/** Tree rows shared by the transcript list, the `/tarefas` overlay and the persistent dock above the editor. */
function taskRows(tasks: Tasks, limit = tasks.length, start = 0, withLabels = false): TreeRow[] {
	const visible = tasks.slice(start, start + limit);
	const rows: TreeRow[] = [];
	if (start > 0) rows.push({ text: `… ${start} antes` });
	for (const task of visible) {
		const reason = task.blockReason !== task.content ? task.blockReason : undefined;
		const needs = task.blockedBy?.map((id) => `#${id}`).join(", ");
		const text = [withLabels && labels[task.status], task.content, reason, needs && `depende de ${needs}`]
			.filter(Boolean)
			.join(" · ");
		rows.push({ status: states[task.status], text: task.id === undefined ? text : `#${task.id} ${text}` });
	}
	const remaining = tasks.length - start - visible.length;
	if (remaining > 0) rows.push({ text: `… mais ${remaining}` });
	return rows;
}

/** Finished work recedes, so the open tasks stand out. */
function taskTree(rows: TreeRow[], theme: Theme, compact: boolean): Tree {
	const shown = rows.map((row) =>
		row.status === "success" || row.status === "cancelled" ? { ...row, text: theme.fg("dim", row.text) } : row,
	);
	return new Tree(shown, getTreeTheme(theme), compact);
}

export function formatTasks(tasks: Tasks): string {
	if (!tasks.length) return "Nenhuma tarefa neste ramo.";
	return [progress(tasks), ...new Tree(taskRows(tasks, tasks.length, 0, true)).render(Infinity)].join("\n");
}

export function showTasks(ui: ExtensionUIContext, manager: ReadonlySessionManager, running: boolean): void {
	const { tasks } = branchSnapshot(manager);
	const open = tasks.filter((task) => task.status !== "completed");
	if (!open.length) {
		ui.setWidget("ciel-tarefas", undefined);
		return;
	}
	const rank = { in_progress: 0, blocked: 1, pending: 2, completed: 3 };
	const visible = running && tasks.length <= 5 ? tasks : open.sort((a, b) => rank[a.status] - rank[b.status]);
	const rows = taskRows(visible, running ? 5 : 3);
	const active = open.find((task) => task.status === "in_progress");
	const title = progress(tasks);
	const updatedAt = running && active ? Date.parse(active.updatedAt) : undefined;
	ui.setWidget("ciel-tarefas", (_tui, theme) => {
		const tree = taskTree(rows, theme, true);
		return {
			invalidate: () => tree.invalidate(),
			render(width) {
				const elapsed =
					updatedAt === undefined
						? ""
						: ` · atualizada há ${formatToolDuration(Math.max(0, Date.now() - updatedAt))}`;
				return [truncateToWidth(theme.fg("toolTitle", title + elapsed), width), ...tree.render(width)];
			},
		};
	});
}

function taskDetails(task: TaskSnapshot["tasks"][number], tasks: Tasks): string[] {
	const lines = [`#${task.id} · ${labels[task.status]}`, task.content];
	if (task.blockReason && task.blockReason !== task.content) lines.push(`Motivo: ${task.blockReason}`);
	for (const id of task.blockedBy ?? []) {
		const dependency = tasks.find((other) => other.id === id);
		lines.push(`Depende de #${id}${dependency ? ` · ${labels[dependency.status]} · ${dependency.content}` : ""}`);
	}
	if (task.attempts !== undefined) lines.push(`Tentativas: ${task.attempts}`);
	if (task.status !== "completed" || task.completedAt) {
		const end = task.completedAt ? Date.parse(task.completedAt) : Date.now();
		lines.push(`Desde a criação: ${formatToolDuration(Math.max(0, end - Date.parse(task.createdAt)))}`);
	}
	lines.push(`Atualizada: ${task.updatedAt}`);
	return lines;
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
	const { tasks } = branchSnapshot(manager);
	return ui.custom<void>((tui, theme, keys, done) => {
		let cursor = 0;
		let details = false;
		let offset = 0;
		let start = 0;
		// The title, the blank line, the footer and the "antes"/"mais" rows stay outside the window.
		const pageSize = () => Math.max(1, tui.terminal.rows - 6);
		return {
			handleInput(data) {
				if (keys.matches(data, "tui.select.cancel")) {
					if (!details) return done();
					details = false;
				} else if (keys.matches(data, "tui.select.confirm") && tasks.length) {
					details = !details;
					offset = 0;
				} else {
					let delta: number;
					if (keys.matches(data, "tui.select.up")) delta = -1;
					else if (keys.matches(data, "tui.select.down")) delta = 1;
					else if (keys.matches(data, "tui.select.pageUp")) delta = -pageSize();
					else if (keys.matches(data, "tui.select.pageDown")) delta = pageSize();
					else return;
					if (details) offset = Math.max(0, offset + delta);
					else {
						cursor = Math.max(0, Math.min(tasks.length - 1, cursor + delta));
						if (Math.abs(delta) > 1) start = cursor;
					}
				}
				tui.requestRender();
			},
			invalidate() {},
			render(width) {
				const size = pageSize();
				start = Math.max(0, Math.min(cursor, Math.max(start, cursor - size + 1), tasks.length - size));
				const rows = taskRows(tasks, size, start, true);
				const selected = rows[cursor - start + Number(start > 0)];
				if (selected) selected.text = theme.bg("selectedBg", selected.text);
				let body: readonly string[];
				if (details) {
					const full = taskDetails(tasks[cursor], tasks).flatMap((line) =>
						wrapTextWithAnsi(line, Math.max(1, width)),
					);
					const height = Math.max(1, tui.terminal.rows - 3);
					offset = Math.max(0, Math.min(offset, full.length - height));
					body = full.slice(offset, offset + height);
				} else if (tasks.length) {
					const title = `── ${progress(tasks)} `;
					const rule = "─".repeat(Math.max(0, width - title.length));
					body = [
						theme.fg("accent", title) + theme.fg("dim", rule),
						"",
						...taskTree(rows, theme, true).render(width),
					];
				} else body = [theme.fg("dim", formatTasks(tasks))];
				const scroll = tasks.length ? `${keyText("tui.select.up")}/${keyText("tui.select.down")} navegar · ` : "";
				const action = tasks.length && !details ? `${keyText("tui.select.confirm")} detalhes · ` : "";
				const lines = [
					...body,
					theme.fg("dim", `${scroll}${action}${keyText("tui.select.cancel")} ${details ? "voltar" : "fechar"}`),
				];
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
	const choices = Array.isArray(options)
		? options.flatMap((option) => {
				const label = text(field(option, "label"));
				return label ? [{ label, recommended: field(option, "recommended") === true }] : [];
			})
		: [];
	const labels = orderedChoices(choices).map((choice) => choiceLabel(choice.label, choice.recommended));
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

/** " 1/8": completed count; empty while the arguments stream in. */
function taskCall(args: unknown): string {
	const tasks = field(args, "tasks");
	if (!Array.isArray(tasks) || !tasks.length) return "";
	return ` ${tasks.filter((task) => field(task, "status") === "completed").length}/${tasks.length}`;
}

/**
 * The tasks an update touched, in their current state. Tasks of one update share its timestamp, so the stored
 * snapshot is enough, also on resume. Lists from before timestamps show every task.
 */
function changedTasks(tasks: Tasks): Tasks {
	const times = tasks.map((task) => text(field(task, "updatedAt")));
	const latest = times.reduce(
		(last, time) => (time && (!last || Date.parse(time) > Date.parse(last)) ? time : last),
		undefined,
	);
	return tasks.filter((_task, index) => times[index] === latest);
}

function cancelledRows(args: unknown): TreeRow[] {
	const ids = field(args, "cancel");
	if (!Array.isArray(ids)) return [];
	return ids
		.filter((id) => typeof id === "number")
		.map((id) => ({ status: "cancelled" as const, text: `#${id} cancelada` }));
}

export const taskRenderers = {
	renderCall(args: unknown, theme, context) {
		return new Text(
			toolActivity(context, theme) +
				theme.fg("toolTitle", theme.bold("Tarefas")) +
				theme.fg("muted", taskCall(args)),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const tasks = context.isError ? undefined : storedTasks(result.details);
		if (!tasks) return textResult(getTextOutput(result, context.showImages), options.expanded, theme, context);
		if (options.expanded && tasks.length) return taskTree(taskRows(tasks), theme, false);
		// The panel above the editor already lists the open tasks: show only what this call did.
		const action = field(context.args, "action");
		if (action === "clear") return new Text(theme.fg("dim", "Lista limpa."), 0, 0);
		if (action === "add" || action === "update") {
			const id = action === "add" ? tasks.at(-1)?.id : field(context.args, "id");
			return taskTree(taskRows(tasks.filter((task) => task.id === id)), theme, true);
		}
		if (!Array.isArray(field(context.args, "tasks")))
			return new Text(theme.fg("dim", tasks.length ? progress(tasks) : formatTasks(tasks)), 0, 0);
		const rows = [...cancelledRows(context.args), ...taskRows(changedTasks(tasks), 3)];
		return rows.length ? taskTree(rows, theme, true) : new Text(theme.fg("dim", formatTasks(tasks)), 0, 0);
	},
} satisfies ToolRenderers;
