// Questions and progress belong to the conversation, never to the project's files or approvals.
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import type { ExtensionUIContext, ToolDefinition, ToolRenderers } from "./extensions/types.ts";
import type { ReadonlySessionManager } from "./session-manager.ts";
import { getTextOutput, toolActivity } from "./tools/render-utils.ts";
import { toolIntent } from "./tools/tool-definition-wrapper.ts";

function renderers(title: string): ToolRenderers {
	return {
		renderCall(_args, theme, context) {
			return new Text(toolActivity(context, theme) + theme.fg("toolTitle", theme.bold(title)), 0, 0);
		},
		renderResult(result, options, theme, context) {
			const output = getTextOutput(result, context.showImages);
			const lines = output.split("\n");
			const preview =
				options.expanded || lines.length <= 6
					? output
					: `${lines.slice(0, 6).join("\n")}\n${context.keyText("app.tools.expand")} para ver tudo`;
			return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), 0, 0);
		},
	};
}

const questionSchema = Type.Object(
	{
		i: toolIntent,
		question: Type.String({ minLength: 1, maxLength: 600 }),
		options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { minItems: 2, maxItems: 8 })),
	},
	{ additionalProperties: false },
);

function singleLine(value: string): string {
	const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
	if (!text) throw new Error("Informe um texto legível.");
	return text;
}

const other = "Escrever outra resposta";

export const askQuestion = {
	name: "ask_question",
	label: "Pergunta",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Ask one question when a user decision matters. Omit options for free text. Never request secrets or use an answer as tool approval.",
	promptSnippet: "Clarify a choice with the user; a skipped question leaves the choice open",
	parameters: questionSchema,
	...renderers("Pergunta"),
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		const question = singleLine(args.question);
		const title = `Pergunta do modelo · ${question}`;
		const options = args.options?.map(singleLine);
		let answer: string | undefined;
		if (options) {
			if (new Set([...options, other]).size !== options.length + 1) throw new Error("Informe opções distintas.");
			answer = await ctx.ui.select(title, [...options, other], { signal });
			signal?.throwIfAborted();
		}
		if (!options || answer === other) {
			answer = await ctx.ui.input(title, "Sua resposta", { signal });
			signal?.throwIfAborted();
		}
		const text = answer?.trim()
			? `Resposta: ${answer}`
			: "Sem resposta. Não presuma uma decisão nem repita a pergunta. Prossiga com o trabalho independente.";
		return {
			content: [{ type: "text", text: `${question}\n${text}` }],
			details: { answered: Boolean(answer?.trim()) },
		};
	},
} satisfies ToolDefinition<typeof questionSchema>;

const tasksSchema = Type.Array(
	Type.Object(
		{
			content: Type.String({ minLength: 1, maxLength: 240 }),
			status: Type.Union([
				Type.Literal("pending"),
				Type.Literal("in_progress"),
				Type.Literal("completed"),
				Type.Literal("blocked"),
			]),
		},
		{ additionalProperties: false },
	),
	{ maxItems: 30 },
);
const snapshot = Compile(Type.Object({ tasks: tasksSchema }));
type Tasks = Static<typeof tasksSchema>;
const taskSchema = Type.Object(
	{
		i: toolIntent,
		tasks: Type.Optional(tasksSchema),
	},
	{ additionalProperties: false },
);

// Read the branch, including entries before compaction. An unsuccessful call never replaces the list.
export function branchTasks(manager: ReadonlySessionManager): Tasks {
	for (
		let entry = manager.getLeafEntry();
		entry;
		entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined
	) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role !== "toolResult" || message.toolName !== "tasklist" || message.isError) continue;
		if (
			snapshot.Check(message.details) &&
			message.details.tasks.every((task) => task.content.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(task.content))
		)
			return message.details.tasks;
	}
	return [];
}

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

export const tasklist = {
	name: "tasklist",
	label: "Tarefas",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Track multi-step work on this branch. Omit tasks to read, send the full list to replace it, or [] to clear. Keep blocked work visible.",
	promptSnippet: "Read or update a short progress list for multi-step work",
	parameters: taskSchema,
	...renderers("Tarefas"),
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		const tasks =
			args.tasks?.map((task) => ({ ...task, content: singleLine(task.content) })) ?? branchTasks(ctx.sessionManager);
		return { content: [{ type: "text", text: formatTasks(tasks) }], details: { tasks } };
	},
} satisfies ToolDefinition<typeof taskSchema>;
