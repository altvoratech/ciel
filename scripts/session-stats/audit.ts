// Adapted from audit.ts. See LICENSE.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, parseSessionEntries, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { ENV_SESSION_DIR, getSessionsDir } from "../../packages/coding-agent/src/config.ts";

interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	requests: number;
}

function emptyUsage(): UsageTotals {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, requests: 0 };
}

function addUsage(into: UsageTotals, from: UsageTotals): void {
	into.input += from.input;
	into.output += from.output;
	into.cacheRead += from.cacheRead;
	into.cacheWrite += from.cacheWrite;
	into.cost += from.cost;
	into.requests += from.requests;
}

function billedTokens(u: UsageTotals): number {
	return u.input + u.output + u.cacheRead + u.cacheWrite;
}

// --------------------------------------------------------------------------
// Per-file scan

interface ToolAgg {
	calls: number;
	argToks: number;
	resultToks: number;
	errors: number;
	/** Σ resultToks × (requests issued after the result landed) — how heavily
	 * the result sat in context for the rest of the session. */
	residency: number;
}
function estTokens(text: string): number {
	return Math.ceil(text.length / 4);
}


interface FileScan {
	usage: UsageTotals;
	toolAgg: Map<string, ToolAgg>;
	compactions: number;
	assistantErrors: number;
	largeResults: number;
	peak: number;
	subagents: UsageTotals;
}
function mergeToolAggs(scans: FileScan[]): Map<string, ToolAgg> {
	const merged = new Map<string, ToolAgg>();
	for (const s of scans) {
		for (const [name, agg] of s.toolAgg) {
			const m = merged.get(name);
			if (m) {
				m.calls += agg.calls;
				m.argToks += agg.argToks;
				m.resultToks += agg.resultToks;
				m.errors += agg.errors;
				m.residency += agg.residency;
			} else {
				merged.set(name, { ...agg });
			}
		}
	}
	return merged;
}

function scanFile(entries: SessionEntry[]) {
	const scan: FileScan = { usage: emptyUsage(), toolAgg: new Map(), compactions: 0,
		assistantErrors: 0, largeResults: 0, peak: 0, subagents: emptyUsage() };
	const pending = new Map<string, string>();
	const resident = new Map<string, number>();
	const tool = (name: string): ToolAgg => {
		let agg = scan.toolAgg.get(name);
		if (!agg) {
			agg = { calls: 0, argToks: 0, resultToks: 0, errors: 0, residency: 0 };
			scan.toolAgg.set(name, agg);
		}
		return agg;
	};

	for (const entry of entries) {
		if (entry.type === "compaction") {
			scan.compactions++;
			resident.clear();
		}
		if (entry.type !== "message") continue;
		const msg = entry.message;
		if (msg.role === "assistant") {
			for (const [name, size] of resident) tool(name).residency += size;
			const usage = msg.usage;
			const u: UsageTotals = {
				input: usage?.input ?? 0,
				output: usage?.output ?? 0,
				cacheRead: usage?.cacheRead ?? 0,
				cacheWrite: usage?.cacheWrite ?? 0,
				cost: usage?.cost?.total ?? 0,
				requests: 1,
			};
			addUsage(scan.usage, u);
			scan.peak = Math.max(scan.peak, u.input + u.cacheRead + u.cacheWrite);

			if (msg.stopReason === "error") scan.assistantErrors++;
			for (const block of msg.content) {
				if (block.type !== "toolCall") continue;
				pending.set(block.id, block.name);
				const agg = tool(block.name);
				agg.calls++;
				agg.argToks += estTokens(JSON.stringify(block.arguments ?? {}));
			}
		} else if (msg.role === "toolResult") {
			const name = pending.get(msg.toolCallId) ?? msg.toolName;
			pending.delete(msg.toolCallId);
			const toks = estTokens(msg.content.filter(block => block.type === "text").map(block => block.text).join(""));
			const agg = tool(name);
			agg.resultToks += toks;
			if (msg.isError) agg.errors++;
			if (toks > 2000) scan.largeResults++;
			resident.set(name, (resident.get(name) ?? 0) + toks);
			if ((name === "subagent" || name === "ciel_delegate") && msg.usage) {
				const u = msg.usage;
				addUsage(scan.subagents, { input:u.input ?? 0, output:u.output ?? 0,
					cacheRead:u.cacheRead ?? 0, cacheWrite:u.cacheWrite ?? 0, cost:u.cost?.total ?? 0, requests:1 });
			}
		}
	}
	return scan;
}

const { values, positionals: [mode = "audit"] } = parseArgs({
	allowPositionals: true,
	options: { "session-dir": { type:"string" }, branch:{ type:"string" }, session:{type:"string"} },
});
const root = resolve(values["session-dir"] ?? process.env[ENV_SESSION_DIR] ?? getSessionsDir());

function* sessions() {
	let matched = false;
	for (const file of readdirSync(root, { recursive:true, withFileTypes:true })) {
		if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
		const path = resolve(file.parentPath, file.name);
		const [header, ...entries] = parseSessionEntries(readFileSync(path, "utf8"));
		if (header?.type !== "session" || (values.session && header.id !== values.session)) continue;
		const byId = new Map(entries.filter(e => e.type !== 'session').map(e => [e.id, e]));
		let id: string | null | undefined = values.branch ?? entries.at(-1)?.id;
		if (values.branch && !byId.has(values.branch)) continue;
		const branch = [];
		while (id != null) {
			const entry = byId.get(id);
			if (!entry) throw new Error("Invalid session ancestry: " + path);
			byId.delete(id);
			branch.push(entry);
			id = entry.parentId;
		}
		matched = true;
		yield { cwd: header.cwd, entries: branch.reverse() };
	}
	if (!matched) throw new Error("No matching sessions");
}

if (mode === "audit" || mode === "tools") {
	const scans = [];
	const usage = emptyUsage(), subagents = emptyUsage();
	let compactions = 0, assistantErrors = 0, largeResults = 0, peak = 0;
	for (const session of sessions()) {
		const scan = scanFile(session.entries);
		scans.push(scan);
		addUsage(usage, scan.usage);
		addUsage(subagents, scan.subagents);
		compactions += scan.compactions;
		assistantErrors += scan.assistantErrors;
		largeResults += scan.largeResults;
		peak = Math.max(peak, scan.peak);
	}
	const tools = Object.fromEntries(mergeToolAggs(scans));
	console.log(JSON.stringify(mode === "tools" ? tools : {
		sessions: scans.length, usage, tokens: billedTokens(usage), subagents, compactions, assistantErrors, largeResults, peak, tools
	}, null, 2));
} else {
	const child = spawn("python3", ["-B", resolve(import.meta.dirname,"analyze.py"), mode,
		String(DEFAULT_MAX_LINES), String(DEFAULT_MAX_BYTES)], { stdio:["pipe","inherit","inherit"] });
	const exit = new Promise((resolve,reject) => child.on("error",reject).on("close",resolve));
	function* stream() {
		for (const session of sessions()) yield JSON.stringify(session) + "\n";
	}
	const [, code] = await Promise.all([pipeline(stream(), child.stdin), exit]);
	if (code !== 0) process.exitCode = 1;
}
