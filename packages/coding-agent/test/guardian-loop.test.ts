import { describe, expect, it } from "vitest";
import { bashInspection } from "../src/core/governance/guardian.ts";
import { ThinkingLoopDetector } from "../src/core/governance/thinking-loop.ts";

function detected(text: string, size = 19) {
	const detector = new ThinkingLoopDetector();
	for (let i = 0; i < text.length; i += size) if (detector.push(text.slice(i, i + size))) return true;
	return detector.finish();
}

describe("thinking loop signals", () => {
	it("detects suffix cycles independently of chunk boundaries", () => {
		for (const size of [1, 17, 512, 8192]) {
			expect(detected(`Initial evidence. ${"checking again ".repeat(50)}`, size)).toBe(true);
			expect(detected("A long repeated sentence that spans several lines.\n".repeat(40), size)).toBe(true);
		}
	});

	it("recognizes near-duplicate prose but not distinct files or structured results", () => {
		const lines = Array.from(
			{ length: 12 },
			(_, i) =>
				`The next step is to consider the available information and verify whether the current approach is appropriate for the task before proceeding with the next action ${i}.`,
		);
		expect(detected(lines.join("\n\n"))).toBe(true);
		expect(detected(lines.map((line, i) => `${line} See src/module${i}.ts`).join("\n"))).toBe(false);
		expect(detected(lines.map((line, i) => `| ${i} | ${line} |`).join("\n"))).toBe(false);
		expect(detected(`\`\`\`ts\n${lines.join("\n")}\n\`\`\``)).toBe(false);
		expect(detected("0 ".repeat(4000))).toBe(false);
	});

	it("recognizes recycled vocabulary even when word order changes", () => {
		const words =
			"review current available evidence consider details before taking action make progress using careful analysis".split(
				" ",
			);
		const lines = Array.from({ length: 18 }, (_, i) =>
			Array.from({ length: words.length }, (_, j) => words[(i + j * ((i % 6) + 1)) % words.length]).join(" "),
		);
		expect(detected(lines.join("\n"))).toBe(true);
	});
});

it("counts Bash inspection pipelines without treating writes or tests as reader calls", () => {
	for (const command of [
		"git status --short",
		`cd src && rg "one|two" . | head -20; git -C /tmp diff -- a.ts`,
		`for f in a b; do n=$(git diff -- "$f" | grep -c '^@@'); echo "$n"; done`,
		"sed -n '3,5p' a.ts",
	]) {
		expect(bashInspection(command), command).toBe(true);
	}
	for (const command of [
		"git add a",
		"git diff && git commit -m update",
		"sed -i 's/a/b/' file",
		"rg foo > log",
		"npm run check",
		"ls; make build",
	]) {
		expect(bashInspection(command), command).toBe(false);
	}
});
