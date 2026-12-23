// Ranking of ciel_skill_search over a catalog like the one that returned SEO and Kotlin skills for "testing".
import { describe, expect, it } from "vitest";
import { normalizeBuildSystemPromptOptions } from "../src/core/prompts/system-prompt.ts";
import type { Skill } from "../src/core/resources/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/resources/source-info.ts";
import { CielSkills } from "../src/core/tools/ciel-skills.ts";

function catalog(entries: Array<[string, string]>): CielSkills {
	const skills: Skill[] = entries.map(([name, description]) => ({
		name,
		description,
		filePath: `/skills/${name}.md`,
		baseDir: "/skills",
		disableModelInvocation: false,
		sourceInfo: createSyntheticSourceInfo("test", { source: "test" }),
	}));
	const search = new CielSkills();
	search.compact(
		normalizeBuildSystemPromptOptions({ cwd: "/", skills, selectedTools: ["read", search.tool.name] }),
		"",
	);
	return search;
}

async function names(search: CielSkills, query: string): Promise<string[]> {
	const result = await search.tool.execute("call", { query });
	const first = result.content[0];
	return first.type === "text" ? JSON.parse(first.text).map((hit: { name: string }) => hit.name) : [];
}

describe("ciel_skill_search", () => {
	const search = catalog([
		["firecrawl-seo-audit", "Audit pages for SEO issues; useful when testing a site."],
		["kotlin-tooling", "Build, run and testing of Kotlin projects."],
		["interactive-testing", "Test and debug Ciel's interactive mode in tmux."],
		["test-driven-development", "Write the failing test first."],
	]);

	it("finds test skills from the Portuguese word and from related forms", async () => {
		expect(await names(search, "teste")).toEqual(["test-driven-development", "interactive-testing"]);
		expect(await names(search, "testing")).toEqual(["interactive-testing", "test-driven-development"]);
	});

	it("still answers from descriptions when no name matches", async () => {
		expect(await names(search, "kotlin projects")).toEqual(["kotlin-tooling"]);
		expect(await names(search, "seo")).toEqual(["firecrawl-seo-audit"]);
	});
});
