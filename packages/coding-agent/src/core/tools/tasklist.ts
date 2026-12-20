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
	taskIds,
	tasksSchema,
} from "./conversation.ts";
import { taskRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const taskSchema = Type.Object(
	{
		i: toolIntent,
		tasks: Type.Optional(tasksSchema),
		revision: Type.Optional(revisionSchema),
		cancel: Type.Optional(taskIds),
	},
	{ additionalProperties: false },
);

async function applyTasks(
	state: TaskSnapshot,
	change: Pick<Static<typeof taskSchema>, "tasks" | "revision" | "cancel">,
	signal?: AbortSignal,
): Promise<TaskSnapshot> {
	const binary = resolve(getPackageDir(), "../../.artifacts/ciel-executor");
	const output = await new Promise<string>((accept, reject) => {
		const child = execFile(binary, ["--tasklist"], { signal, timeout: 5000 }, (error, stdout, stderr) => {
			if (error) reject(new Error(stderr.trim() || `${error.message}. Run make build-executor.`, { cause: error }));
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
		"Omit tasks to read this branch. To update, send the current revision (initially 0) and full list. Keep existing IDs, omit id for new tasks. Name removed open IDs in cancel. Blocked tasks need blockReason or blockedBy IDs. Start or resume before completing.",
	promptSnippet: "Track meaningful steps for nontrivial multi-step work",
	promptGuidelines: [
		"Keep tasks short and update them as work changes. Show blocked dependencies and mark outcomes completed only after verification. Send an update together with the next real tool call; it never takes a turn of its own.",
	],
	parameters: taskSchema,
	...taskRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		let state = branchSnapshot(ctx.sessionManager);
		if (args.tasks) {
			const tasks = args.tasks.map((task) => ({
				...task,
				content: singleLine(task.content),
				...(task.blockReason !== undefined ? { blockReason: singleLine(task.blockReason) } : {}),
			}));
			state = await applyTasks(state, { tasks, revision: args.revision ?? 0, cancel: args.cancel }, signal);
			signal?.throwIfAborted();
		} else if (args.cancel !== undefined || args.revision !== undefined) {
			throw new Error("Provide the complete task list with revision or cancel.");
		}
		const tasks = state.tasks.map(({ id, content, status, blockedBy, blockReason }) => ({
			id,
			content,
			status,
			blockedBy,
			blockReason,
		}));
		return { content: [{ type: "text", text: JSON.stringify({ revision: state.revision, tasks }) }], details: state };
	},
} satisfies ToolDefinition<typeof taskSchema>;
