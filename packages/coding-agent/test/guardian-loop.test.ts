import { describe, expect, it } from "vitest";
import { bashFailure } from "../src/core/governance/bash-diagnostics.ts";
import { bashInspection } from "../src/core/governance/guardian.ts";
import { ReadCoverage } from "../src/core/governance/read-coverage.ts";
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

it("recognizes only silent exit 1 from a standalone search as no matches", () => {
	const silent = "(no output)\n\nCommand exited with code 1";
	for (const command of ["rg x", "grep -q needle file", `rg -n -o 'a|b|c' . -g '*.md'`, `grep -E "(a|b)" file`]) {
		expect(bashFailure(command, silent)).toBe("empty");
	}
	for (const command of [
		"rg x | false",
		`rg 'a|b' | false`,
		`rg "$(false)"`,
		"rg x && false",
		"rg x; false",
		"rg x\nfalse",
		"rg x 2>/dev/null",
		"false",
		undefined,
	]) {
		expect(bashFailure(command, silent)).toBeUndefined();
	}
	expect(bashFailure("rg x", "(no output)\n\nCommand exited with code 2")).toBeUndefined();
	expect(bashFailure("rg x", "file: No such file or directory\n\nCommand exited with code 2")).toBe("paths");
	expect(bashFailure("tool", "Uso: tool\n\nCommand exited with code 1")).toBe("bash-usage");
	expect(bashFailure("ciel invalid", "ciel: Uso: ciel ...\n\nCommand exited with code 1")).toBe("bash-usage");
	expect(bashFailure("npm run check", silent)).toBe("bash-check");
	expect(bashFailure("npx --no-install prettier --list-different .", "file.ts\n\nCommand exited with code 1")).toBe(
		"bash-check",
	);
	expect(bashFailure("npm install prettier", silent)).toBeUndefined();
	expect(bashFailure("rg x", "Command exited with code 127\n\nCommand exited with code 1")).toBeUndefined();
	expect(bashFailure("rg x", "Command timed out after 1 seconds")).toBeUndefined();
});

describe("recent read coverage", () => {
	it.each(["3 more lines in file", "Showing lines 1-2 of 5", "Showing lines 1-2 of 5 (50KB limit)"])(
		"does not count the continuation footer: %s",
		(notice) => {
			const coverage = new ReadCoverage();
			const read = (offset: number, text: string) => coverage.observe({ path: "file", offset }, text, "/work");
			expect(read(1, `a\nb\n\n[${notice}. Use offset=3 to continue.]`)).toBe(false);
			expect(read(1, "a")).toBe(false);
			expect(read(2, "b\n")).toBe(false);
			expect(read(3, "\nd")).toBe(false);
			expect(read(1, "a\nb")).toBe(false);
			expect(read(2, "b\n\nd")).toBe(true);
		},
	);

	it("invalidates all ranges on a changed line and does not mix files or count gaps", () => {
		const coverage = new ReadCoverage();
		const read = (offset: number, text: string, path = "file") => coverage.observe({ path, offset }, text, "/work");
		expect(read(1, "a")).toBe(false);
		expect(read(2, "b", "other")).toBe(false);
		expect(read(3, "c")).toBe(false);
		expect(read(1, "a")).toBe(false);
		expect(read(1, "a\nb\nc")).toBe(false);
		expect(read(2, "b")).toBe(false);
		expect(read(2, "changed")).toBe(false);
		expect(read(1, "a")).toBe(false);
		expect(read(2, "changed")).toBe(false);
		expect(read(1, "a\nchanged")).toBe(true);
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
