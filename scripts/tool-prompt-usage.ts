// Adapted from tool-prompt-usage.ts. See session-stats/LICENSE.
import { parseArgs } from "node:util";
import { runLocal } from "./edit-bench/local-model.mjs";

interface PromptEstimate {
	path: string;
	tokens: number;
	chars: number;
	lines: number;
}

function printTable(estimates: PromptEstimate[]): void {
	const rows = [...estimates].sort((a, b) => b.tokens - a.tokens || a.path.localeCompare(b.path));
	const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
	const totalChars = rows.reduce((sum, row) => sum + row.chars, 0);
	const totalLines = rows.reduce((sum, row) => sum + row.lines, 0);
	const tokenWidth = Math.max(
		"tokens".length,
		String(totalTokens).length,
		...rows.map(row => String(row.tokens).length),
	);
	const charWidth = Math.max("chars".length, String(totalChars).length, ...rows.map(row => String(row.chars).length));
	const lineWidth = Math.max("lines".length, String(totalLines).length, ...rows.map(row => String(row.lines).length));

	const encodingName = "estimated, chars / 4";
	console.log(`Tool prompt token estimates (${encodingName})`);
	console.log(
		`${"tokens".padStart(tokenWidth)}  ${"chars".padStart(charWidth)}  ${"lines".padStart(lineWidth)}  prompt`,
	);
	console.log(`${"-".repeat(tokenWidth)}  ${"-".repeat(charWidth)}  ${"-".repeat(lineWidth)}  ${"-".repeat(6)}`);
	for (const row of rows) {
		console.log(
			`${String(row.tokens).padStart(tokenWidth)}  ${String(row.chars).padStart(charWidth)}  ${String(row.lines).padStart(lineWidth)}  ${row.path}`,
		);
	}
	console.log(`${"-".repeat(tokenWidth)}  ${"-".repeat(charWidth)}  ${"-".repeat(lineWidth)}  ${"-".repeat(6)}`);
	console.log(
		`${String(totalTokens).padStart(tokenWidth)}  ${String(totalChars).padStart(charWidth)}  ${String(totalLines).padStart(lineWidth)}  TOTAL (${rows.length} prompts)`,
	);
}

const { values } = parseArgs({ options: { json: { type: "boolean" }, tools: { type: "string" } } });
const { requests: [request] } = await runLocal({ prompt: "Measure tools", tools: values.tools });
const rows: PromptEstimate[] = [];
function measure(path: string, text: string) {
	rows.push({ path, chars: text.length, tokens: Math.ceil(text.length / 4), lines: text.split("\n").length });
}
for (const message of request.messages) {
	if (message.role === "system" || message.role === "developer") measure(message.role, message.content);
}
for (const tool of request.tools ?? []) {
	measure(tool.function.name + ".description", tool.function.description);
	measure(tool.function.name + ".schema", JSON.stringify(tool.function.parameters));
}
if (values.json) console.log(JSON.stringify(rows, null, 2));
else printTable(rows);
