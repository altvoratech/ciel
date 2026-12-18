import {
	fauxAssistantMessage,
	getCurrentSystemMessage,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { createHarness, getMessageText } from "./harness.ts";

it("suggests declared readers for an initial analise without changing the prompt, mode or tools", async () => {
	const names = ["read", "grep", "write"];
	const h = await createHarness({ initialActiveToolNames: names, allowedToolNames: names });
	try {
		for (const [prompt, matches] of [
			["Analise o projeto", true],
			["agora analise o resto", false],
			["  ANÁLISE: dependências", true],
			["analises anteriores", false],
		] as const) {
			let request: TranscriptContext | undefined;
			h.setResponses([
				(ctx: TranscriptContext) => {
					request = ctx;
					return fauxAssistantMessage("ok");
				},
			]);
			await h.session.prompt(prompt);
			const messages = request!.messages;
			const hint = getCurrentSystemMessage(messages)?.sections?.["ciel-analysis-tools"];
			if (matches) {
				expect(hint).toContain("read, grep");
				expect(hint).not.toMatch(/write|find/);
			} else expect(hint).toBeFalsy();
			expect(getMessageText(messages.at(-1)!)).toBe(prompt);
			expect(getCurrentTools(messages).map((tool) => tool.name)).toEqual(names);
			expect(h.session.cielMode).toBe("build");
		}
	} finally {
		h.cleanup();
	}
});
