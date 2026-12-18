import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { branchTodos, singleLine } from "./conversation.ts";
import { formatTodos, todoRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const parameters = Type.Object(
	{
		i: toolIntent,
		action: Type.Union([Type.Literal("list"), Type.Literal("add"), Type.Literal("toggle"), Type.Literal("clear")]),
		text: Type.Optional(Type.String({ minLength: 1, description: "Todo text for add" })),
		id: Type.Optional(Type.Integer({ minimum: 1, description: "Todo ID for toggle" })),
	},
	{ additionalProperties: false },
);

export const todo = {
	name: "todo",
	label: "Pendências",
	exposure: "model-only",
	defaultActive: false,
	executionMode: "sequential",
	description:
		"Manage this branch's checklist. Use list, add with text, toggle with an id to complete or reopen, or clear to reset the list and IDs.",
	promptSnippet: "Manage individual checklist items by ID on the current branch",
	promptGuidelines: [
		"Use todo for incremental checklist changes. List first if the current state is unclear. Toggle an item to completed only after verification; do not duplicate it in tasklist.",
	],
	parameters,
	...todoRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		let todos = branchTodos(ctx.sessionManager);
		let text: string;
		switch (args.action) {
			case "list":
				text = formatTodos(todos);
				break;
			case "add": {
				if (args.text === undefined) throw new Error("Provide text for add.");
				const item = { id: todos.length + 1, text: singleLine(args.text), done: false };
				todos = [...todos, item];
				text = `Added todo #${item.id}: ${item.text}`;
				break;
			}
			case "toggle": {
				if (args.id === undefined) throw new Error("Provide an id for toggle.");
				const item = todos[args.id - 1];
				if (!item) throw new Error(`Todo #${args.id} not found.`);
				// Never mutate an item shared with an earlier session entry.
				todos = todos.map((t) => (t.id === item.id ? { ...t, done: !t.done } : t));
				text = `Todo #${item.id} ${item.done ? "reopened" : "completed"}`;
				break;
			}
			case "clear":
				text = `Cleared ${todos.length} todos`;
				todos = [];
				break;
		}
		return { content: [{ type: "text", text }], details: { action: args.action, todos, nextId: todos.length + 1 } };
	},
} satisfies ToolDefinition<typeof parameters>;
