import { fauxAssistantMessage, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import promptProbe from "../../examples/extensions/prompt-probe.ts";
import { createHarness } from "./harness.ts";

it.each([
	{ loaded: false, prompt: "Faça a verificação.", expected: false },
	{ loaded: true, prompt: "Faça a verificação.", expected: true },
	{ loaded: true, prompt: "Olá.", expected: false },
])("receives the probe instruction: $loaded, $prompt", async ({ loaded, prompt, expected }) => {
	const harness = await createHarness({ extensionFactories: loaded ? [promptProbe] : [] });
	try {
		let providerSystemPrompt: string | undefined;
		harness.setResponses([
			(context) => {
				providerSystemPrompt = getCurrentSystemPrompt(context.messages);
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt(prompt);

		expect(providerSystemPrompt).toBeDefined();
		expect(providerSystemPrompt?.includes("Para este teste, responda somente CIEL_EXT_OK.")).toBe(expected);
	} finally {
		harness.cleanup();
	}
});
