import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { CompactionEntry } from "../session/session-manager.ts";
import {
	addFileOp,
	createFileOps,
	extractFileOpsFromMessage,
	type FileOperations,
	formatFileOperations,
} from "./utils.ts";

export const DEFAULT_SUMMARY_CHARS = 8192;

/** Use the visible results in this cut, not attempts or the lifetime inventory of the branch. */
export function completedFileOps(history: AgentMessage[], prefix: AgentMessage[]): FileOperations {
	const ops = createFileOps();
	ops.modified = new Set();
	const pending = new Map<string, ToolCall>();
	for (const messages of [history, prefix]) {
		for (const message of messages) {
			if (message.role === "assistant") {
				pending.clear();
				for (const block of message.content) {
					if (block.type === "toolCall") pending.set(block.id, block);
				}
			} else if (message.role === "toolResult") {
				const call = pending.get(message.toolCallId);
				pending.delete(message.toolCallId);
				if (call && call.name === message.toolName && message.isError === false) {
					addFileOp(call.name, call.arguments, ops);
				}
				// A script can fail after completing some of its calls.
				extractFileOpsFromMessage(message, ops);
			}
		}
	}
	return ops;
}

/** Never feed the generated inventory back as prose, including when a split turn reuses the last summary. */
export function previousCheckpoint(entry: CompactionEntry): string {
	let text = entry.summary;
	if (!entry.details) return text;
	// A reviewed or rerouted checkpoint uses the extension protocol. Do not interpret other extensions' details.
	const details = entry.details as { source?: string; modifiedFiles?: string[]; readFiles?: string[] };
	if (entry.fromHook && details.source !== "ciel-compaction") return text;
	for (const tag of ["modified-files", "read-files"]) {
		const paths = tag === "modified-files" ? details.modifiedFiles : details.readFiles;
		if (!paths?.length || !text.endsWith(`\n</${tag}>`)) continue;
		const start = text.lastIndexOf(`\n\n<${tag}>\n`);
		if (start >= 0) text = text.slice(0, start);
	}
	return text;
}

/** Prefer changes to reads. Never cut a path or an XML section in half to make it fit. */
export function checkpointFiles(ops: FileOperations, remaining: number) {
	const modified = ops.modified ?? new Set([...ops.edited, ...ops.written]);
	const modifiedFiles: string[] = [];
	const readFiles: string[] = [];
	function include(paths: string[], selected: string[], limit: number, tag: string) {
		for (const path of paths.reverse()) {
			if (selected.length === limit) break;
			if (/[\r\n<>]/.test(path)) continue;
			const cost = path.length + 1 + (selected.length ? 0 : `\n\n<${tag}>\n</${tag}>`.length);
			if (cost > remaining) continue;
			remaining -= cost;
			selected.push(path);
		}
	}
	include([...modified], modifiedFiles, 8, "modified-files");
	include(
		[...ops.read].filter((path) => !modified.has(path)),
		readFiles,
		4,
		"read-files",
	);
	return { readFiles, modifiedFiles, suffix: formatFileOperations(readFiles, modifiedFiles) };
}
