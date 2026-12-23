/**
 * Prints a session's run trace (`<session>.trace.ndjson`), with native Pi span trees.
 *
 * Usage: npm run trace -- [--follow] [--run <id>] [--json | --content [--full]] [session file, .trace.ndjson or session id]
 *   Without a file, reads the most recent session of the current directory. A session id, or its first characters,
 *   picks that session of the current directory. `npm run trace:live` follows the most recent one with --content.
 *   --follow   keep reading as the session writes
 *   --run      only the records of one run
 *   --json     print the raw lines
 *   --content  under each request, the messages it added and the response, from `<session>.payload.ndjson`
 *              (written with CIEL_TRACE_PAYLOAD=1, as `npm run dev:trace` does)
 *   --full     with --content, print whole texts instead of one line each
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { ENV_SESSION_DIR, expandTildePath, getAgentDir } from "../packages/coding-agent/src/config.ts";
import {
	formatTraceRecord,
	type RunTraceRecord,
	type TraceContent,
} from "../packages/coding-agent/src/core/diagnostics/run-trace.ts";
import {
	findMostRecentSession,
	getDefaultSessionDir,
} from "../packages/coding-agent/src/core/session/session-manager.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		follow: { type: "boolean" },
		run: { type: "string" },
		json: { type: "boolean" },
		content: { type: "boolean" },
		full: { type: "boolean" },
	},
});
if (values.json && values.content) {
	console.error("--json prints raw trace lines; use --content without --json.");
	process.exit(1);
}

const override = process.env[ENV_SESSION_DIR];
const sessionDir = override ? resolve(expandTildePath(override)) : getDefaultSessionDir(process.cwd(), getAgentDir());

function traceFile(argument: string | undefined): string | undefined {
	if (!argument && values.follow) {
		const files = existsSync(sessionDir)
			? readdirSync(sessionDir).filter((name) => name.endsWith(".trace.ndjson"))
			: [];
		let latest: string | undefined;
		let newest = -1;
		for (const name of files) {
			const path = join(sessionDir, name);
			const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
			if (modified !== undefined && modified > newest) {
				latest = path;
				newest = modified;
			}
		}
		return latest;
	}
	if (argument && /^[0-9a-f-]{6,}$/i.test(argument) && !existsSync(argument)) {
		const id = argument.toLowerCase();
		const matches = existsSync(sessionDir)
			? [
					...new Set(
						readdirSync(sessionDir)
							.filter((name) => /\.(jsonl|trace\.ndjson)$/.test(name) && name.split("_").at(-1)!.startsWith(id))
							.map((name) => name.replace(/\.jsonl$/, ".trace.ndjson")),
					),
				]
			: [];
		if (matches.length !== 1) {
			console.error(
				matches.length
					? `Session id ${argument} matches ${matches.length} sessions; use more characters.`
					: `No session ${argument} in ${sessionDir}.`,
			);
			process.exit(1);
		}
		return join(sessionDir, matches[0]!);
	}
	if (argument) {
		const path = resolve(expandTildePath(argument));
		return path.endsWith(".trace.ndjson") ? path : `${path.replace(/\.jsonl$/, "")}.trace.ndjson`;
	}
	const session = findMostRecentSession(sessionDir, process.cwd());
	return session ? `${session.replace(/\.jsonl$/, "")}.trace.ndjson` : undefined;
}

let file = traceFile(positionals[0]);
if (!values.follow && (!file || !existsSync(file))) {
	console.error(file ? `No trace at ${file}` : "No session found for this directory.");
	process.exit(1);
}
if (!file) console.error("Aguardando a primeira execução do Ciel…");

// Messages from the provider payload, whatever its API: Responses `input`, Messages/Completions `messages`,
// Gemini `contents`, plus a top-level system prompt.
interface Item {
	role: string;
	id?: string;
	text: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function textOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("\n");
	const object = record(value);
	if (!object) return value === undefined ? "" : JSON.stringify(value);
	if (typeof object.text === "string") return object.text;
	if (object.content !== undefined) return textOf(object.content);
	if (object.output !== undefined) return textOf(object.output);
	return JSON.stringify(object);
}

function call(name: unknown, args: unknown): Item {
	return { role: "tool call", text: `${String(name)} ${typeof args === "string" ? args : JSON.stringify(args)}` };
}

function blockItems(role: string, block: unknown): Item[] {
	if (typeof block === "string") return [{ role, text: block }];
	const b = record(block);
	if (!b) return [];
	if (b.type === "thinking" || b.type === "redacted_thinking" || b.thought === true) return [];
	if (b.type === "tool_use") return [call(b.name, b.input)];
	if (b.type === "tool_result")
		return [
			{
				role: "tool result",
				id: typeof b.tool_use_id === "string" ? b.tool_use_id : undefined,
				text: textOf(b.content),
			},
		];
	const functionCall = record(b.functionCall);
	if (functionCall) return [call(functionCall.name, functionCall.args)];
	const functionResponse = record(b.functionResponse);
	if (functionResponse) return [{ role: "tool result", text: textOf(functionResponse.response) }];
	return typeof b.text === "string" ? [{ role, text: b.text }] : [];
}

function entryItems(entry: unknown): Item[] {
	const e = record(entry);
	if (!e) return [];
	if (e.type === "function_call" || e.type === "custom_tool_call") return [call(e.name, e.arguments ?? e.input)];
	if (e.type === "function_call_output" || e.type === "custom_tool_call_output")
		return [
			{ role: "tool result", id: typeof e.call_id === "string" ? e.call_id : undefined, text: textOf(e.output) },
		];
	if (typeof e.role !== "string") return [];
	const role = e.role === "tool" ? "tool result" : e.role;
	const parts = e.content ?? e.parts;
	const items = Array.isArray(parts) ? parts.flatMap((part) => blockItems(role, part)) : blockItems(role, parts);
	if (role === "tool result" && typeof e.tool_call_id === "string") for (const item of items) item.id = e.tool_call_id;
	if (Array.isArray(e.tool_calls)) {
		for (const toolCall of e.tool_calls) {
			const fn = record(record(toolCall)?.function);
			if (fn) items.push(call(fn.name, fn.arguments));
		}
	}
	return items;
}

function payloadItems(payload: unknown): Item[] {
	const p = record(payload);
	if (!p) return [];
	const items: Item[] = [];
	if (typeof p.instructions === "string") items.push({ role: "instructions", text: p.instructions });
	if (p.system !== undefined) items.push({ role: "system", text: textOf(p.system) });
	const systemInstruction = record(p.systemInstruction);
	if (systemInstruction) items.push({ role: "system", text: textOf(systemInstruction.parts) });
	if (typeof p.input === "string") items.push({ role: "user", text: p.input });
	for (const list of [p.input, p.messages, p.contents])
		if (Array.isArray(list)) items.push(...list.flatMap(entryItems));
	return items;
}

function terminal(text: string): string {
	return text.replace(
		/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

function show(marker: string, label: string, text: string): string {
	text = terminal(text);
	const prefix = `      ${marker} ${label}: `;
	if (values.full) return prefix + text.replaceAll("\n", `\n${" ".repeat(prefix.length)}`);
	const line = text.replace(/\s+/g, " ").trim();
	return prefix + (line.length > 160 ? `${line.slice(0, 160)}… (${text.length} caracteres)` : line);
}

type PrivateEntry = TraceContent & { run: string; contentId: string };
const calls = new Map<string, unknown>();
const results = new Map<string, string>();
let previousHead: Item[] = [];
let previous: Item[] = [];

const same = (a: Item | undefined, b: Item | undefined) =>
	a?.role === b?.role && a?.id === b?.id && a?.text === b?.text;
const instruction = (item: Item) => item.role === "system" || item.role === "developer" || item.role === "instructions";

// The leading instructions print when they change; the history prints from the first message the previous
// request did not have. The model's own turns come back as history; they print once, as responses.
function requestLines(items: Item[]): string[] {
	let split = 0;
	while (split < items.length && instruction(items[split]!)) split++;
	const head = items.slice(0, split);
	const body = items.slice(split);
	const lines = head
		.filter((item, index) => !same(item, previousHead[index]))
		.map((item) => show("▸", item.role, item.text));
	let start = 0;
	while (start < previous.length && start < body.length && same(body[start], previous[start])) start++;
	if (start < previous.length) lines.push(`      ▸ contexto refeito a partir da mensagem ${start + 1}`);
	previousHead = head;
	previous = body;
	for (const item of body.slice(start)) {
		if (item.role === "tool result" && item.id && results.get(item.id) === item.text) continue;
		if (item.role !== "assistant" && item.role !== "model" && item.role !== "tool call")
			lines.push(show("▸", item.role, item.text));
	}
	return lines;
}

function responseLines(response: AssistantMessage): string[] {
	const lines = response.content.flatMap((block) => {
		if (block.type === "text") return [show("◂", "texto", block.text)];
		if (block.type === "thinking") return [show("◂", "raciocínio", block.thinking)];
		if (block.type === "toolCall") {
			calls.set(block.id, block.arguments);
			return [show("◂", "toolCall", `${block.name} ${JSON.stringify(block.arguments, null, values.full ? 2 : 0)}`)];
		}
		return [];
	});
	if (response.errorMessage) lines.push(show("◂", "erro", response.errorMessage));
	return lines;
}

// Keeps the offset at the last newline, so a line still being written is read on the next pass.
function reader(path: string): () => string[] {
	let offset = 0;
	return () => {
		if (!existsSync(path)) return [];
		const fd = openSync(path, "r");
		try {
			const size = fstatSync(fd).size;
			if (size < offset) offset = 0;
			if (size === offset) return [];
			const buffer = Buffer.alloc(size - offset);
			readSync(fd, buffer, 0, buffer.length, offset);
			const end = buffer.lastIndexOf(10);
			if (end === -1) return [];
			offset += end + 1;
			return buffer.toString("utf8", 0, end).split("\n").filter(Boolean);
		} finally {
			closeSync(fd);
		}
	};
}

function parse<T>(line: string): T | undefined {
	try {
		return JSON.parse(line) as T;
	} catch {
		return undefined; // A torn or foreign line: skip it.
	}
}

let readTrace: (() => string[]) | undefined;
let readPayloads: (() => string[]) | undefined;
let owner: number | undefined;
let payloadFile: string;
const contents = new Map<string, PrivateEntry>();
let warned = false;

function poll(): void {
	if (values.follow && !positionals.length) {
		if (owner && !existsSync(`/proc/${owner}`)) owner = undefined;
		if (!owner) {
			const latest = traceFile(undefined);
			if (latest !== file) {
				file = latest;
				readTrace = undefined;
				contents.clear();
				warned = false;
				previousHead = [];
				previous = [];
			}
		}
	}
	if (!file) return;
	if (!readTrace || !readPayloads) {
		payloadFile = file.replace(/\.trace\.ndjson$/, ".payload.ndjson");
		readTrace = reader(file);
		readPayloads = reader(payloadFile);
		if (values.follow) console.error(`Sessão: ${terminal(basename(file, ".trace.ndjson"))}`);
	}
	// The writer commits the content first. Snapshot the public stream before reading its references.
	const lines = readTrace();
	if (!lines.length) return;
	if (values.content) {
		for (const line of readPayloads()) {
			const entry = parse<PrivateEntry>(line);
			if (entry?.contentId) contents.set(entry.contentId, entry);
		}
		if (!warned && !values.follow && !existsSync(payloadFile)) {
			warned = true;
			console.error(`No payload at ${payloadFile}. Capture it with npm run dev:trace.`);
		}
	}
	for (const line of lines) {
		const event = parse<RunTraceRecord>(line);
		if (!event) continue;
		// On-disk records from before span capture cannot be rendered by Pi.
		if (!values.json && event.type === "model_telemetry" && !Array.isArray(event.spans)) {
			console.error("Registro de telemetria sem spans; consulte --json.");
			continue;
		}
		if (event.type === "run_start") {
			owner = event.pid;
			calls.clear();
			results.clear();
		}
		const entry = event.contentId ? contents.get(event.contentId) : undefined;
		if (event.contentId) contents.delete(event.contentId);
		if (values.run && event.run !== values.run) continue;
		if (values.json) {
			console.log(line);
			continue;
		}
		console.log(terminal(formatTraceRecord(event)));
		if (!values.content) continue;
		if (event.contentId && (!entry || entry.run !== event.run)) {
			console.error(`Conteúdo indisponível para ${event.run} · ${event.type}`);
			continue;
		}
		if (event.type === "request_start" && !entry && !warned) {
			warned = true;
			console.error(`Requisição #${event.n} sem payload capturado. Para ativar: npm run dev:trace.`);
		}
		if (!entry) continue;
		switch (entry.kind) {
			case "input":
				console.log(show("▸", "entrada original", entry.prompt));
				for (const extension of entry.extensions) {
					console.log(show("▸", "extensão · systemPrompt", extension.path));
					console.log(show("▸", "instrução", extension.text));
				}
				break;
			case "arguments":
				if (event.type === "tool_start" && isDeepStrictEqual(calls.get(event.toolCallId), entry.args)) break;
				console.log(show("▸", "argumentos", JSON.stringify(entry.args, null, values.full ? 2 : 0) ?? ""));
				break;
			case "result": {
				const result = textOf(entry.result);
				if (event.type === "tool") results.set(event.toolCallId, result);
				console.log(show("◂", "resultado", result));
				break;
			}
			case "payload":
				for (const item of requestLines(payloadItems(entry.payload))) console.log(item);
				calls.clear();
				results.clear();
				break;
			case "response":
				for (const item of responseLines(entry.response)) console.log(item);
				break;
		}
	}
}

poll();
if (values.follow) setInterval(poll, 500);
