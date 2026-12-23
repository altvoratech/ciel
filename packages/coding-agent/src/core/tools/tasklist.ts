import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { type Static, Type } from "typebox";
import { getPackageDir } from "../../config.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import {
	branchSnapshot,
	isTaskSnapshot,
	revisionSchema,
	singleLine,
	type TaskSnapshot,
	taskEditFields,
	taskIds,
	tasksSchema,
} from "./conversation.ts";
import { taskRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const taskSchema = Type.Object(
	{
		i: toolIntent,
		revision: Type.Optional(revisionSchema),
		action: Type.Optional(Type.Union([Type.Literal("add"), Type.Literal("update"), Type.Literal("clear")])),
		...taskEditFields,
		tasks: Type.Optional(tasksSchema),
		cancel: Type.Optional(taskIds),
	},
	{ additionalProperties: false },
);

async function applyTasks(
	state: TaskSnapshot,
	change: Omit<Static<typeof taskSchema>, "i">,
	signal?: AbortSignal,
): Promise<TaskSnapshot> {
	const binary = resolve(getPackageDir(), "../../bin/ciel-executor");
	const output = await new Promise<string>((accept, reject) => {
		const child = execFile(binary, ["--tasklist"], { signal, timeout: 5000 }, (error, stdout, stderr) => {
			if (error) reject(new Error(stderr.trim() || `${error.message}. Run npm run build:native.`, { cause: error }));
			else accept(stdout);
		});
		child.stdin?.on("error", reject);
		child.stdin?.end(JSON.stringify({ state, change }));
	});
	const result: unknown = JSON.parse(output);
	if (!isTaskSnapshot(result)) throw new Error("Invalid task snapshot from ciel-executor.");
	return result;
}

export const tasklist = {
	name: "tasklist",
	label: "Tarefas",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Read the branch list with no arguments. Changes need the current revision (initially 0). Actions: add with content (default pending), update with id and changed fields, clear to restart IDs at 1. Add/update return only that task. For bulk changes send tasks instead, keeping existing IDs and omitting id for new items. Include removed open IDs in cancel, even on clear. Blocked needs blockReason or blockedBy. Start or resume before completing.",
	promptSnippet: "Track meaningful steps for nontrivial multi-step work",
	promptGuidelines: [
		"Track agreed work, not suggestions. Keep tasks short. Prefer add and update for one task. Clear a finished list before starting unrelated work. Keep open tasks unless explicitly cancelled. Show blocked dependencies and verify before completing. Pair updates with the next real tool call.",
	],
	parameters: taskSchema,
	...taskRenderers,
	async execute(_id, { i: _intent, ...change }, signal, _update, ctx) {
		signal?.throwIfAborted();
		let state = branchSnapshot(ctx.sessionManager);
		if (Object.keys(change).length) {
			if (change.content !== undefined) change.content = singleLine(change.content);
			if (change.blockReason !== undefined) change.blockReason = singleLine(change.blockReason);
			if (change.tasks) {
				change.tasks = change.tasks.map((task) => ({
					...task,
					content: singleLine(task.content),
					...(task.blockReason !== undefined ? { blockReason: singleLine(task.blockReason) } : {}),
				}));
			}
			state = await applyTasks(state, change, signal);
			signal?.throwIfAborted();
		}
		// Keep the complete snapshot for replay, but do not echo unrelated tasks to the model.
		const target = change.action === "add" ? state.lastId : change.id;
		const tasks = target === undefined ? state.tasks : state.tasks.filter((task) => task.id === target);
		const result = {
			revision: state.revision,
			tasks: tasks.map(({ id, content, status, blockedBy, blockReason }) => ({
				id,
				content,
				status,
				blockedBy,
				blockReason,
			})),
		};
		return { content: [{ type: "text", text: JSON.stringify(result) }], details: state };
	},
} satisfies ToolDefinition<typeof taskSchema>;
