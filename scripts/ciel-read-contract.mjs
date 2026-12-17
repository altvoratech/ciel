// Compare the CLI's text results with the same tool fed raw bytes by the Rust daemon.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadToolDefinition } from "../packages/coding-agent/dist/core/tools/read.js";
import { DEFAULT_MAX_BYTES } from "../packages/coding-agent/dist/core/tools/truncate.js";
import { Connection, localDaemon } from "../packages/env/dist/index.js";
import { Executor } from "../packages/coding-agent/dist/core/executor.js";

const cwd = mkdtempSync(join(tmpdir(), "ciel-read-"));
const connection = new Connection({ command: [localDaemon()] });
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
	console.log(`Ciel: ${cases.length} text cases, image, errors and mid-stream abort matched through Go/Rust.`);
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
		}
	}
} finally {
	executor.close();
	await connection.close();
	rmSync(cwd, { recursive: true, force: true });
}
