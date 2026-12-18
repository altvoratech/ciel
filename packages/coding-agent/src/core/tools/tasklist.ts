import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { branchTasks, singleLine, tasksSchema } from "./conversation.ts";
import { taskRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const taskSchema = Type.Object({ i: toolIntent, tasks: Type.Optional(tasksSchema) }, { additionalProperties: false });

export const tasklist = {
	name: "tasklist",
	label: "Tarefas",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Track tasks for the current branch. Omit tasks to read the list, send the complete list to replace it, or send [] to clear it.",
	promptSnippet: "Track meaningful steps for nontrivial multi-step work",
	promptGuidelines: [
		"Keep tasks short and update them as work changes. Show blocked dependencies and mark outcomes completed only after verification. Send an update together with the next real tool call; it never takes a turn of its own.",
	],
	parameters: taskSchema,
	...taskRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		const tasks =
			args.tasks?.map((task) => ({ ...task, content: singleLine(task.content) })) ?? branchTasks(ctx.sessionManager);
		return { content: [{ type: "text", text: JSON.stringify({ tasks }) }], details: { tasks } };
	},
} satisfies ToolDefinition<typeof taskSchema>;
