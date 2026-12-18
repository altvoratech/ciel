import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import type { ReadonlySessionManager } from "../session-manager.ts";

export function singleLine(value: string): string {
	const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
	if (!text) throw new Error("Provide non-blank text.");
	return text;
}

export const tasksSchema = Type.Array(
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
export type Tasks = Static<typeof tasksSchema>;

export function storedTasks(details: unknown): Tasks | undefined {
	if (
		snapshot.Check(details) &&
		details.tasks.every((task) => task.content.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(task.content))
	)
		return details.tasks;
	return undefined;
}

const todosSchema = Type.Array(
	Type.Object({ id: Type.Integer({ minimum: 1 }), text: Type.String({ minLength: 1 }), done: Type.Boolean() }),
);
export type Todos = Static<typeof todosSchema>;
const todoSnapshot = Compile(Type.Object({ todos: todosSchema, nextId: Type.Integer({ minimum: 1 }) }));

function storedTodos(details: unknown): Todos | undefined {
	if (
		todoSnapshot.Check(details) &&
		details.nextId === details.todos.length + 1 &&
		details.todos.every(
			(item, index) => item.id === index + 1 && item.text.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item.text),
		)
	)
		return details.todos;
	return undefined;
}

// Include entries before compaction. An unsuccessful call never replaces the list.
function branchList<T>(
	manager: ReadonlySessionManager,
	name: string,
	decode: (details: unknown) => T[] | undefined,
): T[] {
	for (
		let entry = manager.getLeafEntry();
		entry;
		entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined
	) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role !== "toolResult" || message.toolName !== name || message.isError) continue;
		const items = decode(message.details);
		if (items) return items;
	}
	return [];
}

export function branchTasks(manager: ReadonlySessionManager): Tasks {
	return branchList(manager, "tasklist", storedTasks);
}

export function branchTodos(manager: ReadonlySessionManager): Todos {
	return branchList(manager, "todo", storedTodos);
}
