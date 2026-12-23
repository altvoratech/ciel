// Linux comparison: same public tools, alternating order, with one persistent native bridge.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Executor } from "../packages/coding-agent/dist/core/execution/executor.js";
import { createAllTools } from "../packages/coding-agent/dist/core/tools/index.js";

assert.equal(process.env.CIEL_EXECUTOR, "rust", "run with CIEL_EXECUTOR=rust");
const cwd = mkdtempSync(join(tmpdir(), "ciel-tools-"));
const executor = new Executor();
const tools = [createAllTools(cwd), createAllTools(cwd, executor.tools(true))];

function rss() {
	const family = new Set([String(process.pid)]);
	let total = 0;
	for (const row of execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n")) {
		const [pid, parent, kb, name] = row.trim().split(/\s+/);
		if (family.has(parent) && (name === "ciel-executor" || name === "pi-env")) family.add(pid);
		if (family.has(pid)) total += Number(kb);
	}
	return (total / 1024).toFixed(1);
}

async function compare(name, args, content) {
	const times = [[], []];
	for (let round = 0; round <= 9; round++) {
		const outputs = [];
		for (const side of round % 2 ? [1, 0] : [0, 1]) {
			if (name === "edit") writeFileSync(join(cwd, args.path), content);
			const start = performance.now();
			const result = await tools[side][name].execute("bench", args);
			if (round) times[side].push(performance.now() - start);
			outputs.push(name === "bash" ? result.content : result);
			if (name === "edit" || name === "write") {
				assert.equal(readFileSync(join(cwd, args.path), "utf8"), name === "edit" ? content.replace("needle", "found") : content);
			}
		}
		assert.deepEqual(outputs[0], outputs[1], name);
	}
	const medians = times.map(values => values.sort((a, b) => a - b)[4].toFixed(2));
	console.log(`${name}: Node ${medians[0]} ms; Go/Rust ${medians[1]} ms; RSS ${rss()} MiB`);
}

try {
	console.log(`Idle RSS ${rss()} MiB`);
	for (const count of [1, 512]) {
		const dir = `files-${count}`;
		const path = `${dir}/a.txt`;
		mkdirSync(join(cwd, dir));
		for (let i = 1; i < count; i++) writeFileSync(join(cwd, dir, `${i}.txt`), "");
		const content = `needle\n${"a".repeat(count * 2048)}\n`;
		writeFileSync(join(cwd, path), content);
		console.log(`${count} files, ${content.length} bytes`);
		await compare("read", { path });
		await compare("ls", { path: dir });
		await compare("find", { path: dir, pattern: "a.txt" });
		await compare("grep", { path: dir, pattern: "needle" });
		await compare("bash", { command: `wc -c < ${path}` });
		await compare("write", { path, content }, content);
		await compare("edit", { path, edits: [{ oldText: "needle", newText: "found" }] }, content);
	}
} finally {
	executor.close();
	rmSync(cwd, { recursive: true, force: true });
}
