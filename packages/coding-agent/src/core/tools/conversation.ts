import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import type { ReadonlySessionManager } from "../session/session-manager.ts";

export function singleLine(value: string): string {
	const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
	if (!text) throw new Error("Provide non-blank text.");
	return text;
}

export function orderedChoices<T extends { recommended?: boolean }>(choices: T[]): T[] {
	return choices.toSorted((a, b) => Number(b.recommended === true) - Number(a.recommended === true));
}

export function choiceLabel(label: string, recommended?: boolean): string {
	return recommended ? `${label} (recomendado)` : label;
}

const id = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const revisionSchema = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const taskIds = Type.Array(id, { maxItems: 30, uniqueItems: true });
const line = Type.String({ minLength: 1, maxLength: 240 });
const fields = {
	content: line,
	status: Type.Union([
		Type.Literal("pending"),
		Type.Literal("in_progress"),
		Type.Literal("completed"),
		Type.Literal("blocked"),
	]),
};
const blockers = { blockedBy: Type.Optional(taskIds), blockReason: Type.Optional(line) };
export const taskEditFields = {
	id: Type.Optional(id),
	content: Type.Optional(fields.content),
	status: Type.Optional(fields.status),
	...blockers,
};
const limits = { maxItems: 30 };
const strict = { additionalProperties: false };
export const tasksSchema = Type.Array(Type.Object({ ...fields, ...blockers, id: Type.Optional(id) }, strict), limits);
const legacy = Compile(Type.Object({ tasks: Type.Array(Type.Object(fields, strict), limits) }, strict));
const timestamp = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$" });
const snapshotSchema = Type.Object(
	{
		revision: revisionSchema,
		lastId: revisionSchema,
		tasks: Type.Array(
			Type.Object(
				{
					...fields,
					...blockers,
					id,
					createdAt: timestamp,
					updatedAt: timestamp,
					attempts: Type.Optional(id),
					startedAt: Type.Optional(timestamp),
					completedAt: Type.Optional(timestamp),
				},
				strict,
			),
			limits,
		),
	},
	strict,
);
const snapshot = Compile(snapshotSchema);
export type TaskSnapshot = Static<typeof snapshotSchema>;
export type Tasks = Static<typeof tasksSchema>;

function validText(tasks: Tasks): boolean {
	return tasks.every(
		(task) => task.content.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(task.content + (task.blockReason ?? "")),
	);
}

export function isTaskSnapshot(value: unknown): value is TaskSnapshot {
	return (
		snapshot.Check(value) &&
		validText(value.tasks) &&
		value.tasks.every((task) => task.id <= value.lastId) &&
		new Set(value.tasks.map((task) => task.id)).size === value.tasks.length
	);
}

export function storedTasks(details: unknown): Tasks | undefined {
	if (isTaskSnapshot(details) || (legacy.Check(details) && validText(details.tasks))) return details.tasks;
	return undefined;
}

// Follow the active lineage through compaction, not the most recent JSONL line.
export function branchSnapshot(manager: ReadonlySessionManager, from = manager.getLeafId()): TaskSnapshot {
	for (
		let entry = from ? manager.getEntry(from) : undefined;
		entry;
		entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined
	) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role !== "toolResult" || message.toolName !== "tasklist" || message.isError) continue;
		const details = message.details;
		if (isTaskSnapshot(details)) return details;
		if (!legacy.Check(details) || !validText(details.tasks)) continue;
		// Old entries have no identities. Anchor their first observed state to this entry, not the resume time.
		const tasks = details.tasks.map((task, index) => ({
			...task,
			id: index + 1,
			createdAt: entry.timestamp,
			updatedAt: entry.timestamp,
			...(task.status === "blocked" ? { blockReason: task.content } : {}),
		}));
		return { revision: 1, lastId: tasks.length, tasks };
	}
	return { revision: 0, lastId: 0, tasks: [] };
}

export function branchTasks(manager: ReadonlySessionManager): Tasks {
	return branchSnapshot(manager).tasks;
}

// Never promote free-form historical task text to system instructions.
export function taskReminder(manager: ReadonlySessionManager): string | undefined {
	const { revision, tasks } = branchSnapshot(manager);
	const open = tasks.filter((task) => task.status !== "completed");
	if (!open.length) return undefined;
	const states = open.map(
		(task) => `#${task.id} ${task.status}${task.blockedBy?.length ? ` (needs ${task.blockedBy.join(",")})` : ""}`,
	);
	return `Task revision ${revision}; ${tasks.length - open.length}/${tasks.length} completed. Open: ${states.join("; ")}. Read tasklist for details before changing unfamiliar tasks.`;
}
