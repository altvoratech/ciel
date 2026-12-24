import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getBuiltinPromptsPath } from "../../config.ts";

export type ModelPrompt = `models/${"gpt" | "gpt-astra" | "claude" | "open-reasoning"}`;

type PromptFile =
	| `core/${"tool-policy" | "delegation" | "delivery" | "communication"}`
	| `modes/${"analysis" | "plan" | "plan-execution" | "read-only" | "build"}`
	| ModelPrompt
	| `policy/${"approvals" | "permission-gate" | "protected-paths"}`
	| `guardian/${"repeat" | "failures" | "search" | "search-cycle" | "reread" | "batch" | "local-path" | "paths" | "policy" | "policy-rewrite" | "partial" | "pace" | "thinking" | "tasks"}`
	| `guardian/${"edit" | "edit-repeat" | "edit-ambiguous" | "edit-overlap" | "edit-unchanged" | "edit-input"}`
	| `guardian/${"bash-command" | "bash-usage" | "bash-check" | "policy-output" | "policy-publish"}`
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
		let text: string;
		try {
			text = readFileSync(path, "utf8").trim();
		} catch (error) {
			// Without the mode text a request would run with weaker instructions, so it stops here.
			throw new Error(`Missing built-in prompt: ${path}. Restore packages/coding-agent/prompts from the checkout.`, {
				cause: error,
			});
		}
		if (!text)
			throw new Error(`Empty built-in prompt: ${path}. Restore packages/coding-agent/prompts from the checkout.`);
		this.cache.set(file, text);
		return text;
	}
}
