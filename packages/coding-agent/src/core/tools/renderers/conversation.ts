import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionUIContext, ToolRenderers } from "../../extensions/types.ts";
import type { ReadonlySessionManager } from "../../session-manager.ts";
import { branchTasks, storedTasks, type Tasks } from "../conversation.ts";
import { getTextOutput, toolActivity } from "../render-utils.ts";

const labels = { pending: "Pendente", in_progress: "Em andamento", completed: "Concluída", blocked: "Bloqueada" };

function progress(tasks: Tasks): string {
	return `Tarefas: ${tasks.filter((task) => task.status === "completed").length}/${tasks.length}`;
}

export function formatTasks(tasks: Tasks): string {
	if (!tasks.length) return "Nenhuma tarefa neste ramo.";
	return [progress(tasks), ...tasks.map((task) => `${labels[task.status]} · ${task.content}`)].join("\n");
}

export function showTasks(ui: ExtensionUIContext, manager: ReadonlySessionManager): void {
	const tasks = branchTasks(manager);
	const current =
		tasks.find((task) => task.status === "in_progress") ?? tasks.find((task) => task.status !== "completed");
	ui.setWidget(
		"ciel-tarefas",
		current
			? [truncateToWidth(`${progress(tasks)} · ${labels[current.status]} · ${current.content}`, 90, "…")]
			: undefined,
	);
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
