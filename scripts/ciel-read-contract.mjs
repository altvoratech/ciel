// Compare the CLI's text results with the same tool fed raw bytes by the Rust daemon.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadToolDefinition } from "../packages/coding-agent/dist/core/tools/read.js";
import { DEFAULT_MAX_BYTES } from "../packages/coding-agent/dist/core/tools/truncate.js";
import { Connection } from "../packages/env/src/connection.ts";
import { daemon } from "../packages/env/test/daemon.ts";
import { Executor } from "../packages/coding-agent/dist/core/execution/executor.js";

const cwd = mkdtempSync(join(tmpdir(), "ciel-read-"));
const connection = new Connection({ command: [daemon] });
const local = createReadToolDefinition(cwd);
const executor = new Executor();
const nativeOptions = executor.tools(true).read;
assert.ok(nativeOptions.operations, "run with CIEL_EXECUTOR=rust");
const native = createReadToolDefinition(cwd, nativeOptions);
const remote = createReadToolDefinition(cwd, {
	operations: {
		access: async (path) => {
			await connection.request("lstat", { path });
		},
		readFile: () => assert.fail("expected streaming for text"),
		async *createReadStream(path, { signal }) {
			const { json, session } = await connection.request("open", { path, noFollow: false }, { signal });
			const handle = json.handle;
			try {
				while (true) {
					const { payload } = await connection.request("pread", { handle, length: 4096 }, { session, signal });
					if (payload.length === 0) break;
					yield payload;
				}
			} finally {
				await connection.request("close", { handle }, { session });
			}
		},
	},
});

// The reference daemon is also a child of Node. Only count pi-env under our bridge.
function resident() {
	const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
		.trim().split("\n").map(line => line.trim().split(/\s+/));
	const node = rows.find(([pid]) => Number(pid) === process.pid);
	const bridge = rows.find(([, parent, , name]) => parent === node[0] && name === "ciel-executor");
	const daemon = rows.find(([, parent, , name]) => parent === bridge[0] && name === "pi-env");
	const parts = [node, bridge, daemon].map(row => Number(row[2]) / 1024);
	console.log(`RSS Node + Go + Rust: ${parts.map(n => n.toFixed(1)).join(" + ")} = ${parts.reduce((a,b) => a+b).toFixed(1)} MiB`);
}

try {
	const cases = [
		["empty", "", {}],
		["bom", "\uFEFFa", {}],
		["bom-limit", `\uFEFF${"a".repeat(DEFAULT_MAX_BYTES)}`, {}],
		["split-utf8", `${"b".repeat(4095)}é\nfim`, {}],
		["lines", "um\r\ndois\r\ntrês\n", { offset: 2, limit: 1 }],
		["invalid-utf8", Buffer.from([0x61, 0xe2, 0x82, 0x0a]), {}],
		["long", "linha\n".repeat(10000), {}],
		["frame-utf8", `${"a".repeat(262143)}é\nfim`, { offset: 2 }],
		["range", `skip\n${"é\n".repeat(50000)}fim`, { offset: 3, limit: 40000 }],
		["zero-limit", "a\nb\n", { offset: 2, limit: 0 }],
		["trailing", `${"a".repeat(DEFAULT_MAX_BYTES)}\nx`, {}],
		["split-cap", `a\n${"b".repeat(DEFAULT_MAX_BYTES-3)}\u{10348}`, {}],
		["invalid-tail", Buffer.concat([Buffer.alloc(65535, 97), Buffer.from([0xe2, 0x82])]), {}],
		["empty-last", "abc\n", { offset: 2 }],
		["large", "0123456789abcdef".repeat(1024 * 512), {}],
	];
	for (const [name, content, range] of cases) {
		const path = join(cwd, `${name}.txt`);
		writeFileSync(path, content);
		const args = { path, ...range };
		const expected = await local.execute(name, args);
		assert.deepEqual(await remote.execute(name, args), expected, name);
		assert.deepEqual(await native.execute(name, args), expected, name);
	}
	const path = join(cwd, "image.dat");
	writeFileSync(path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
	const image = await local.execute("image", { path });
	assert.equal(image.content[1].type, "image");
	assert.deepEqual(await native.execute("image", { path }), image);
	for (const args of [{ path: cwd }, { path: "missing" }, { path: "lines.txt", offset: 200 }]) {
		const expected = await local.execute("error", args).catch((error) => error);
		assert.ok(expected instanceof Error);
		await assert.rejects(native.execute("error", args), { message: expected.message });
	}
	const abort = new AbortController();
	const stream = nativeOptions.operations.createReadStream(join(cwd, "large.txt"), { signal: abort.signal });
	assert.equal((await stream.next()).done, false);
	abort.abort();
	await assert.rejects(stream.next(), /aborted/);
	const cancel = new AbortController();
	const selection = nativeOptions.operations.selectLines(join(cwd, "large.txt"), 0, undefined, cancel.signal);
	cancel.abort();
	await assert.rejects(selection, /aborted/);
	assert.equal((await nativeOptions.operations.selectLines(join(cwd, "lines.txt"), 1, 2)).truncation.content, "dois\r");
	console.log(`Ciel: ${cases.length} text cases, image, errors, stream and readText cancellation matched through Go/Rust.`);
	if (process.argv.includes("--bench")) {
		for (const [label, tool] of [["Node", local], ["Go/Rust", native]]) {
			const before = process.memoryUsage.rss();
			const durations = [];
			for (let i = 0; i < 9; i++) {
				const start = performance.now();
				await tool.execute("bench", { path: "large.txt" });
				durations.push(performance.now() - start);
			}
			console.log(`${label} 8 MiB: median ${durations.sort((a,b) => a-b)[4].toFixed(1)} ms; Node RSS delta ${((process.memoryUsage.rss()-before)/1048576).toFixed(1)} MiB`);
			if (tool === native && process.platform === "linux") resident();
		}
	}
} finally {
	executor.close();
	await connection.close();
	rmSync(cwd, { recursive: true, force: true });
}
