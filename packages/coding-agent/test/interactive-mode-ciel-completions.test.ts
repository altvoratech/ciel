import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

// The base provider is a private method: the test calls it on a stand-in for `this`.
type BaseProviderHost = { createBaseAutocompleteProvider(): AutocompleteProvider };

function createProvider(): AutocompleteProvider {
	const fakeThis = {
		session: { promptTemplates: [], extensionRunner: { getRegisteredCommands: () => [] } },
		skillCommands: new Map(),
		settingsManager: { getEnableSkillCommands: () => false },
		sessionManager: { getCwd: () => process.cwd() },
		fdPath: undefined,
	};
	const host = InteractiveMode.prototype as unknown as BaseProviderHost;
	return host.createBaseAutocompleteProvider.call(fakeThis);
}

async function suggest(text: string) {
	const result = await createProvider().getSuggestions([text], 0, text.length, {
		signal: new AbortController().signal,
	});
	return result && { prefix: result.prefix, values: result.items.map((item: { value: string }) => item.value) };
}

describe("direct session commands", () => {
	test("lists actions without a command prefix or aliases", async () => {
		const result = await suggest("/");
		expect(result?.values).toEqual(
			expect.arrayContaining([
				"ask",
				"plan",
				"build",
				"mode",
				"tasks",
				"plans",
				"tools",
				"instructions",
				"changes",
				"permissions",
				"revoke",
				"reopen",
				"trace",
			]),
		);
		for (const name of ["ciel", "analise", "tarefas", "plano", "planos"]) expect(result?.values).not.toContain(name);
	});

	test("completes instruction settings", async () => {
		expect(await suggest("/instructions ")).toEqual({ prefix: "", values: ["on", "off", "status"] });
		expect(await suggest("/instructions st")).toEqual({ prefix: "st", values: ["status"] });
	});

	test("keeps plan management separate from switching modes", async () => {
		expect(await suggest("/plans ")).toEqual({
			prefix: "",
			values: ["open", "save", "export", "status", "revise", "execute"],
		});
		expect(await suggest("/plans exe")).toEqual({ prefix: "exe", values: ["execute"] });
	});
});
