import assert from "node:assert";
import { describe, it } from "node:test";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";

describe("CombinedAutocompleteProvider slash-command filter", () => {
	const commands = [
		{ name: "skill:deep-research", description: "Multi-agent deep research" },
		{ name: "skill:research-idea", description: "Refine a raw idea into a falsifiable seed" },
		{ name: "skill:to-sidecar", description: "Route work to a sidecar" },
		{ name: "skill:brainstorm", description: "Generate ideas" },
		{ name: "skill:firecrawl-monitor" },
		{ name: "skill:remotion" },
		{ name: "model", description: "Select the active model" },
	];

	async function suggestionsFor(prefix: string): Promise<string[]> {
		const provider = new CombinedAutocompleteProvider(commands, process.cwd());
		const line = `/${prefix}`;
		const result = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});
		assert.ok(result, `expected suggestions for "/${prefix}"`);
		return result.items.map((item) => item.value);
	}

	it("keeps bare skill names grouped and ranks matches inside the group", async () => {
		assert.deepStrictEqual(await suggestionsFor("idea"), ["skill:"]);
		const items = await suggestionsFor("skill:idea");
		assert.equal(items[0], "skill:research-idea");
		assert.ok(items.indexOf("skill:deep-research") > items.indexOf("skill:research-idea"));
	});

	it("offers /model first for /mo and opens the matching skills only on selection", async () => {
		const provider = new CombinedAutocompleteProvider(commands, process.cwd());
		const result = await provider.getSuggestions(["/mo"], 0, 3, { signal: new AbortController().signal });
		assert.ok(result);
		assert.deepStrictEqual(
			result.items.map((item) => item.value),
			["model", "skill:"],
		);
		assert.equal(result.items[1]?.description, "2 skills");
		const applied = provider.applyCompletion(["/mo"], 0, 3, result.items[1]!, result.prefix);
		assert.equal(applied.lines[0], "/skill:mo");
		assert.equal(applied.cursorCol, "/skill:mo".length);
		assert.deepStrictEqual((await suggestionsFor("skill:mo")).sort(), ["skill:firecrawl-monitor", "skill:remotion"]);
		assert.deepStrictEqual(await suggestionsFor("mod"), ["model"]);
	});

	it("completes commands after leading whitespace and preserves it", async () => {
		const provider = new CombinedAutocompleteProvider([{ name: "model" }], process.cwd());
		for (const [line, expected] of [
			[" /", " /model "],
			["  /mod", "  /model "],
			["\t/mod", "\t/model "],
		] as const) {
			const result = await provider.getSuggestions([line], 0, line.length, {
				signal: new AbortController().signal,
			});
			assert.ok(result);
			assert.equal(result.prefix, line.trimStart());
			assert.deepStrictEqual(
				result.items.map((item) => item.value),
				["model"],
			);
			const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
			assert.equal(applied.lines[0], expected);
			assert.equal(applied.cursorCol, expected.length);
		}
	});

	it("completes command arguments after leading whitespace", async () => {
		const provider = new CombinedAutocompleteProvider(
			[
				{
					name: "model",
					getArgumentCompletions: (prefix: string) => {
						assert.equal(prefix, "son");
						return [{ value: "sonnet", label: "sonnet" }];
					},
				},
			],
			process.cwd(),
		);
		const line = "  /model son";
		const result = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});
		assert.ok(result);
		assert.equal(result.prefix, "son");
		const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
		assert.equal(applied.lines[0], "  /model sonnet");
	});

	it("collapses skills into one namespace row at the root menu", async () => {
		const provider = new CombinedAutocompleteProvider(commands, process.cwd());
		const result = await provider.getSuggestions(["/"], 0, 1, { signal: new AbortController().signal });
		assert.ok(result);
		assert.equal(result.items[0]?.value, "skill:");
		assert.equal(result.items[0]?.description, "6 skills");
		assert.ok(result.items.some((item) => item.value === "model"));
		assert.ok(!result.items.some((item) => item.value.startsWith("skill:deep")));
		const applied = provider.applyCompletion(["/"], 0, 1, result.items[0]!, result.prefix);
		assert.equal(applied.lines[0], "/skill:");
		assert.equal(applied.cursorCol, "/skill:".length);
	});

	it("expands all skills after the skill namespace and keeps explicit skill: queries working", async () => {
		const all = await suggestionsFor("skill:");
		assert.deepStrictEqual(
			all,
			commands.filter((command) => command.name.startsWith("skill:")).map((command) => command.name),
		);
		const items = await suggestionsFor("skill:side");
		assert.ok(items.includes("skill:to-sidecar"));
	});

	it("keeps fuzzy skill-prefix shorthand working", async () => {
		assert.deepStrictEqual(await suggestionsFor("sk"), ["skill:"]);
		assert.deepStrictEqual(await suggestionsFor("skbra"), ["skill:"]);
		const items = await suggestionsFor("skill:skbra");
		assert.ok(items.includes("skill:brainstorm"));
	});

	it("opens an independent namespace with the original query", async () => {
		const provider = new CombinedAutocompleteProvider([...commands, { name: "task:deploy" }], process.cwd());
		const result = await provider.getSuggestions(["/deploy"], 0, 7, { signal: new AbortController().signal });
		assert.ok(result);
		assert.equal(result.items[0]?.value, "task:");
		assert.equal(
			provider.applyCompletion(["/deploy"], 0, 7, result.items[0]!, result.prefix).lines[0],
			"/task:deploy",
		);
	});
});
