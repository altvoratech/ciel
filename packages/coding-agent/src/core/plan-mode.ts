import { contentText } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import type { CielMode } from "./ciel-mode.ts";

export const planStepsEntry = "ciel-plan-steps";

// Neither reasoning nor fenced examples are plan instructions or progress reports.
function publicLines(reply: AssistantMessage): string[] {
	let fence: string | undefined;
	return contentText(reply.content, "\n")
		.split(/\r?\n/)
		.filter((line) => {
			const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
			if (fence) {
				if (delimiter?.startsWith(fence) && line.trim() === delimiter) fence = undefined;
				return false;
			}
			fence = delimiter;
			return !delimiter;
		});
}

export function extractPlanSteps(reply: AssistantMessage): string[] {
	const lines = publicLines(reply);
	const header = lines.findLastIndex((line) => /^ {0,3}(?:#{1,6}\s+)?\*{0,2}Plan(?:o)?:\*{0,2}\s*$/i.test(line));
	if (header < 0) return [];
	const steps: string[] = [];
	let indent: number | undefined;
	let interrupted = false;
	for (const line of lines.slice(header + 1)) {
		if (!line.trim()) continue;
		if (/^ {0,3}#{1,6}\s/.test(line)) break;
		const item = /^( *)(\d+)[.)]\s+(.+)$/.exec(line);
		if (!item) {
			if (/^\s*(?:\d+|[-*+]\s)/.test(line)) return [];
			if (/^[^\s].*:\**\s*$/.test(line)) break;
			interrupted = true;
			continue;
		}
		if (interrupted) return [];
		indent ??= item[1].length;
		// A single extra space is not enough to nest beneath a numbered item.
		if (item[1].length >= indent + 2) continue;
		const text = item[3].trim();
		if (
			indent > 3 ||
			item[1].length !== indent ||
			item[2] !== String(steps.length + 1) ||
			!text ||
			/^[/-]/.test(text)
		)
			return [];
		steps.push(text);
	}
	return steps;
}

/** Replayed only after the latest mode switch on the selected branch, including before compaction. */
export class PlanMode {
	readonly previous: CielMode;
	steps: string[] = [];
	revising = false;
	readonly done = new Set<number>();

	constructor(previous: CielMode) {
		this.previous = previous;
	}

	restoreSteps(data: unknown): void {
		this.steps = Array.isArray(data) && data.every((s: unknown) => typeof s === "string" && s.trim()) ? data : [];
		// An empty revision supersedes the previous proposal until a valid replacement arrives.
		this.revising = !this.steps.length;
	}

	get complete(): boolean {
		return this.steps.length > 0 && this.done.size === this.steps.length;
	}

	observe(reply: AssistantMessage): void {
		if (this.complete || (reply.stopReason !== "stop" && reply.stopReason !== "toolUse")) return;
		for (const line of publicLines(reply)) {
			if (!/^(?:\[done:\s*\d+\]\s*)+$/i.test(line)) continue;
			for (const match of line.matchAll(/\d+/g)) {
				const step = Number(match[0]);
				if (step >= 1 && step <= this.steps.length) this.done.add(step);
			}
		}
	}

	lines(compact = false): string[] {
		if (this.revising) return ["Plano B: revisão pendente. Solicite uma nova proposta."];
		const lines = [`Plano B: ${this.done.size}/${this.steps.length}`];
		for (const [i, step] of this.steps.entries()) {
			if (compact && lines.length === 6) {
				lines.push(`… mais ${this.steps.length - i} em /plan status`);
				break;
			}
			const line = `${this.done.has(i + 1) ? "[x]" : "[ ]"} ${i + 1}. ${stripTerminalSequences(step)}`;
			lines.push(compact ? truncateToWidth(line, 64) : line);
		}
		return lines;
	}

	remaining(): string {
		return this.steps.flatMap((step, i) => (this.done.has(i + 1) ? [] : [`${i + 1}. ${step}`])).join("\n");
	}
}
