import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { TUI } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { withBuiltInRenderers } from "../../src/core/tools/renderers/index.ts";
import { ToolExecutionComponent } from "../../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../src/utils/ansi.ts";
import { createHarness, getMessageText } from "./harness.ts";

it("guides the next inference once per empty find target and request without blocking retries", async () => {
	const names = ["find", "ls", "grep", "read"];
	const h = await createHarness({
		initialActiveToolNames: names,
		allowedToolNames: names,
		prepareProject(cwd) {
			writeFileSync(join(cwd, ".gitignore"), "digest-*.html\n");
			writeFileSync(join(cwd, "digest-1.html"), "saved");
			writeFileSync(join(cwd, "visible.txt"), "visible");
		},
	});
	try {
		initTheme("dark");
		const find = (pattern: string) =>
			fauxAssistantMessage(fauxToolCall("find", { pattern }), { stopReason: "toolUse" });
		const results: string[] = [];
		const capture = (ctx: TranscriptContext) => {
			const last = ctx.messages.findLast((message) => message.role === "toolResult");
			expect(last?.isError).toBe(false);
			if (last && results.length === 0) {
				const row = new ToolExecutionComponent(
					"find",
					last.toolCallId,
					{ pattern: "digest-1.html" },
					{},
					withBuiltInRenderers("find", undefined),
					{ requestRender: () => {} } as unknown as TUI,
					h.tempDir,
				);
				row.setGrouped();
				row.updateResult(last);
				expect(stripAnsi(row.render(80).join("\n")).trim()).toMatch(/0 items$/);
			}
			results.push(getMessageText(last));
		};
		for (const prompt of ["Locate digest-1.html and digest-2.html", "Check digest-1.html again"]) {
			h.setResponses([
				() => find("digest-1.html"),
				(ctx) => {
					capture(ctx);
					return find("digest-1.html");
				},
				(ctx) => {
					capture(ctx);
					return find("digest-2.html");
				},
				(ctx) => {
					capture(ctx);
					return find("visible.txt");
				},
				(ctx) => {
					capture(ctx);
					return fauxAssistantMessage("done");
				},
			]);
			await h.session.prompt(prompt);
			const [first, repeated, other, match] = results.splice(0);
			expect(first).toMatch(
				/No files found matching pattern[\s\S]*\.gitignore[\s\S]*ls[\s\S]*grep[\s\S]*read[\s\S]*STOP[\s\S]*anti-loop/,
			);
			expect(repeated).toBe("No files found matching pattern");
			expect(other).toBe(first);
			expect(match).toBe("visible.txt");
		}
	} finally {
		h.cleanup();
	}
});
