/**
 * Prints a session's run trace (`<session>.trace.ndjson`), one line per event.
 *
 * Usage: npm run trace -- [--follow] [--run <id>] [--json] [session file or .trace.ndjson]
 *   Without a file, reads the most recent session of the current directory.
 *   --follow  keep reading as the session writes
 *   --run     only the records of one run
 *   --json    print the raw lines
 */
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ENV_SESSION_DIR, expandTildePath, getAgentDir } from "../packages/coding-agent/src/config.ts";
import { formatTraceRecord, type RunTraceRecord } from "../packages/coding-agent/src/core/run-trace.ts";
import { findMostRecentSession, getDefaultSessionDir } from "../packages/coding-agent/src/core/session-manager.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { follow: { type: "boolean" }, run: { type: "string" }, json: { type: "boolean" } },
});

function traceFile(argument: string | undefined): string | undefined {
	if (argument) {
		const path = resolve(expandTildePath(argument));
		return path.endsWith(".trace.ndjson") ? path : `${path.replace(/\.jsonl$/, "")}.trace.ndjson`;
	}
	const override = process.env[ENV_SESSION_DIR];
	const sessionDir = override ? resolve(expandTildePath(override)) : getDefaultSessionDir(process.cwd(), getAgentDir());
	const session = findMostRecentSession(sessionDir, process.cwd());
	return session ? `${session.replace(/\.jsonl$/, "")}.trace.ndjson` : undefined;
}

const file = traceFile(positionals[0]);
if (!file || (!existsSync(file) && !values.follow)) {
	console.error(file ? `No trace at ${file}` : "No session found for this directory.");
	process.exit(1);
}

function print(line: string): void {
	let record: RunTraceRecord;
	try {
		record = JSON.parse(line);
	} catch {
		return; // A torn or foreign line: skip it.
	}
	if (values.run && record.run !== values.run) return;
	console.log(values.json ? line : formatTraceRecord(record));
}

// Keeps the offset at the last newline, so a line still being written is read on the next pass.
let offset = 0;
function readNew(): void {
	if (!existsSync(file!)) return;
	const fd = openSync(file!, "r");
	try {
		const size = fstatSync(fd).size;
		if (size < offset) offset = 0;
		if (size === offset) return;
		const buffer = Buffer.alloc(size - offset);
		readSync(fd, buffer, 0, buffer.length, offset);
		const end = buffer.lastIndexOf(10);
		if (end === -1) return;
		for (const line of buffer.toString("utf8", 0, end).split("\n")) if (line) print(line);
		offset += end + 1;
	} finally {
		closeSync(fd);
	}
}

readNew();
if (values.follow) setInterval(readNew, 500);
