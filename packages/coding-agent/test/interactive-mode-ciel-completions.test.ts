// The /ciel argument completions repeat the typed argument text, because the editor replaces the whole prefix.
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

describe("/ciel argument completions", () => {
	test("offers the subcommands first", async () => {
		expect(await suggest("/ciel ")).toEqual({
			prefix: "",
			values: ["modo", "instrucoes", "mudancas", "trace", "reabrir", "permissoes", "revogar"],
		});
		expect(await suggest("/ciel mo")).toEqual({ prefix: "mo", values: ["modo", "permissoes"] });
	});

	test("offers the modes after modo, keeping the typed subcommand in the value", async () => {
		expect(await suggest("/ciel modo ")).toEqual({
			prefix: "modo ",
			values: ["modo analise", "modo plan", "modo build", "modo status"],
		});
		expect(await suggest("/ciel modo pl")).toEqual({ prefix: "modo pl", values: ["modo plan"] });
	});

	test("lists the direct mode commands", async () => {
		const result = await suggest("/");
		expect(result?.values).toEqual(expect.arrayContaining(["analise", "plan", "build"]));
	});
});
