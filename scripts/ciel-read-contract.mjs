// Compare the CLI's text results with the same tool fed raw bytes by the Rust daemon.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReadToolDefinition } from "../packages/coding-agent/dist/core/tools/read.js";
import { DEFAULT_MAX_BYTES } from "../packages/coding-agent/dist/core/tools/truncate.js";
import { Connection, localDaemon } from "../packages/env/dist/index.js";

const cwd = mkdtempSync(join(tmpdir(), "ciel-read-"));
const connection = new Connection({ command: [localDaemon()] });
const local = createReadToolDefinition(cwd);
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
	];
	for (const [name, content, range] of cases) {
		const path = join(cwd, `${name}.txt`);
		writeFileSync(path, content);
		const args = { path, ...range };
		const expected = await local.execute(name, args);
		assert.deepEqual(await remote.execute(name, args), expected, name);
	}
	console.log(`Ciel: ${cases.length} CLI read cases matched Rust byte streams.`);
} finally {
	await connection.close();
	rmSync(cwd, { recursive: true, force: true });
}
