import assert from "node:assert/strict";
import { test } from "node:test";
import { asciiTreeSymbols, Tree } from "../src/components/tree.ts";
import { stripTerminalSequences, visibleWidth } from "../src/utils.ts";

test("compact rows recover the full label on resize, including styled wide characters", () => {
	const text = `\x1b[36m${"東京".repeat(23)} fim\x1b[0m`;
	const tree = new Tree([{ text, status: "running" }, { text: "… mais 2 tarefas" }], {}, true);
	for (const width of [1, 5, 55, 80, 120]) {
		const lines = tree.render(width);
		assert.equal(lines.length, 2);
		assert.ok(lines.every((line) => visibleWidth(line) <= width));
		if (width >= 55) {
			assert.match(stripTerminalSequences(lines[0]), /^├─ ◉ /);
			assert.equal(stripTerminalSequences(lines[0]).endsWith(" fim"), width === 120);
			assert.match(lines[1], /^└─ /);
		}
	}
});

test("wrapped siblings align continuations and terminate the last branch", () => {
	const tree = new Tree(
		[
			{ text: "first second", status: "success" },
			{ text: "third\nfourth", status: "error" },
		],
		{
			symbols: asciiTreeSymbols,
			marker: (_, text) => `\x1b[32m${text}\x1b[0m`,
		},
	);
	assert.deepEqual(
		tree.render(11).map((line) => stripTerminalSequences(line).trimEnd()),
		["|- + first", "|    second", "`- x third", "     fourth"],
	);
});
