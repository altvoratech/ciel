import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getBuiltinPromptsPath } from "../../config.ts";

type PromptFile =
	| `core/${"engineering" | "communication" | "tool-use"}`
	| `modes/${"analysis" | "plan" | "read-only" | "build"}`
	| `models/${"gpt" | "claude" | "open-reasoning"}`
	| "policy/approvals"
	| `tools/${"codemode" | "project-map"}`;

/** One snapshot per run, including subsequent calls in the same tool loop. */
export class BuiltinPrompts {
	private readonly cache = new Map<PromptFile, string>();

	beginRun(): void {
		this.cache.clear();
	}

	read(file: PromptFile): string {
		const cached = this.cache.get(file);
		if (cached !== undefined) return cached;
		const path = join(getBuiltinPromptsPath(), `${file}.md`);
		const text = readFileSync(path, "utf8").trim();
		if (!text) throw new Error(`Empty built-in prompt: ${path}`);
		this.cache.set(file, text);
		return text;
	}
}
