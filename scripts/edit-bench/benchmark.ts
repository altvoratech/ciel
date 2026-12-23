// Report formatting adapted from eval-bench-runs.ts. See ../session-stats/LICENSE.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createEditTool } from "@earendil-works/pi-coding-agent";
import { runLocal } from "./local-model.mjs";

function printMd(headers: string[], data: string[][]): void {
	console.log(`| ${headers.join(" | ")} |`);
	console.log(`|${headers.map(() => "---").join("|")}|`);
	for (const r of data) console.log(`| ${r.join(" | ")} |`);
}
function printTable(headers: string[], data: string[][]): void {
	const widths = headers.map((h, i) => Math.max(h.length, ...data.map(r => r[i].length)));
	const row = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join("  ");
	console.log(row(headers));
	console.log(widths.map(w => "-".repeat(w)).join("  "));
	for (const r of data) console.log(row(r));
}

const { values } = parseArgs({ options: { format: { type:"string", default:"table" } } });
function loadFixture(name: string) {
	return JSON.parse(execFileSync("python3", ["-B", join(import.meta.dirname, name)], { encoding:"utf8" }));
}
const { initial, expected, prompt }: { initial:string; expected:string; prompt:string } = loadFixture("scenario.py");
const fixtures: Record<string,string> = loadFixture("fixtures.py");
const rows = [];
const start = performance.now();
const run = await runLocal({ initial, prompt, tools:"read,edit", steps:[
	{ name:"read", args:{ path:"test.rs" } },
	{ name:"edit", args:{ path:"test.rs", edits:[{ oldText:initial, newText:expected }] } },
] });
rows.push({ scenario:"local-model", ok:run.content === expected, ms:Math.round(performance.now()-start) });

const cwd = mkdtempSync(join(tmpdir(),"ciel-edit-"));
try {
	const edit = createEditTool(cwd);
	async function check(scenario: string, input: string, pairs: string[][], expected: string, reject?: RegExp) {
		const path = "sample.txt";
		const file = join(cwd,path);
		writeFileSync(file,input);
		const start = performance.now();
		let error = "";
		try {
			await edit.execute(scenario,{ path, edits:pairs.map(([oldText,newText])=>({ oldText,newText })) });
		} catch (e) {
			error = String(e);
		}
		const ok = (reject ? reject.test(error) : !error) && readFileSync(file,"utf8") === expected;
		rows.push({ scenario, ok, ms:Math.round(performance.now()-start), ...(!ok && { error }) });
	}
	for (const [name,text] of Object.entries(fixtures)) {
		const first = text.split("\n")[0];
		await check(name,text,[[first,first+" changed"]],text.replace(first,first+" changed"));
	}
	await check("duplicate","ab ab",[["ab","cd"]],"ab ab",/occurrences|unique/i);
	await check("overlap","abcd",[["ab","A"],["bc","B"]],"abcd",/overlap/i);
	await check("multi","one two",[["one","1"],["two","2"]],"1 2");
	await check("unicode-crlf","ação\r\n雪\r\n",[["雪","sol"]],"ação\r\nsol\r\n");
	const prefix = "row\n".repeat(50000);
	await check("large",prefix+"needle",[["needle","done"]],prefix+"done");
	await check("stale","new revision",[["old revision","done"]],"new revision",/not find|not found/i);
	await check("retry","new revision",[["new revision","done"]],"done");
} finally {
	rmSync(cwd,{recursive:true,force:true});
}
const headers = ["scenario", "ok", "ms"];
const data = rows.map(row=>[row.scenario,String(row.ok),String(row.ms)]);
switch (values.format) {
	case "json": console.log(JSON.stringify(rows,null,2)); break;
	case "csv": console.log([headers,...data].map(row=>row.join(",")).join("\n")); break;
	case "md": printMd(headers,data); break;
	case "table": printTable(headers,data); break;
	default: throw new Error("Expected json, md, csv or table");
}
if (rows.some(row=>!row.ok)) process.exitCode = 1;
