import type { InlineExtension } from "../core/extensions/types.ts";
import questionExtension from "../core/tools/question.ts";
import codemodeExtension from "./codemode/index.ts";
import compactionExtension from "./compaction.ts";
import llamaExtension from "./llama/index.ts";
import mcpExtension from "./mcp/index.ts";
import sessionSummaryExtension from "./session-summary.ts";
import toolSearchExtension from "./tool-search/index.ts";

export const builtInExtensions: InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	// Each replaceable extension yields its own commands/tools to third-party implementations.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "compaction", factory: compactionExtension, replaceable: true, builtin: true },
	{ name: "session-summary", factory: sessionSummaryExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
	{ name: "question", factory: questionExtension, replaceable: true, builtin: true },
];
