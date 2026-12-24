// Search only the model-visible catalog of the current run, without reading skill bodies.
import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/index.ts";
import type { NormalizedBuildSystemPromptOptions } from "../prompts/system-prompt.ts";
import { formatSkillDescription, formatSkillIndex, type Skill } from "../resources/skills.ts";

const aliases = new Map(
	Object.entries({
		busca: "search",
		pesquisa: "research",
		pesquisar: "research",
		migracao: "migration",
		seguranca: "security",
		imagem: "image",
		imagens: "image",
		relatorio: "report",
		documentacao: "documentation",
		banco: "database",
		preco: "pricing",
		precos: "pricing",
		teste: "test",
		testes: "test",
		testar: "test",
	}),
);
const stop = new Set(
	"a an the de da do das dos e em para um uma ou and for in of to with como use skill skills".split(" "),
);

function normalize(text: string): string {
	return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function words(text: string): string[] {
	return normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

// "test" finds "testing" and "test-driven"; shorter words would match too much.
function related(a: string, b: string): boolean {
	return a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
}

function rank(catalog: readonly Skill[], query: string) {
	const tokens = new Set<string>();
	for (const token of words(query)) {
		if (stop.has(token)) continue;
		tokens.add(token);
		const alias = aliases.get(token);
		if (alias) tokens.add(alias);
	}
	const mentioned = new Set(normalize(query).match(/[\p{L}\p{N}_-]+/gu));
	const hits = catalog
		.map((skill) => {
			const name = words(skill.name);
			const description = new Set(words(skill.description));
			const explicit = mentioned.has(normalize(skill.name));
			let score = explicit ? 1000 : 0;
			let nameMatch = false;
			for (const token of tokens) {
				const points = name.includes(token) ? 5 : name.some((word) => related(word, token)) ? 3 : 0;
				if (points && token.length >= 3) nameMatch = true;
				score += points || Number(description.has(token));
			}
			return { skill, score, explicit, nameMatch };
		})
		.filter((hit) => hit.score > 0);
	return hits.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
}

function search(catalog: readonly Skill[], query: string) {
	const hits = rank(catalog, query);
	// Once a name matches, a lone word in another skill's description is noise.
	const named = hits.some((hit) => hit.nameMatch || hit.explicit);
	return hits
		.filter((hit) => !named || hit.score >= 2)
		.slice(0, 5)
		.map(({ skill }) => ({ name: skill.name, description: skill.description.slice(0, 220), path: skill.filePath }));
}

const schema = Type.Object({ query: Type.String({ minLength: 1, maxLength: 500 }) });

export class CielSkills {
	private catalog: Skill[] = [];

	readonly tool = {
		name: "ciel_skill_search",
		label: "Buscar skills",
		promptSnippet: "Find relevant skills on demand",
		description: "Search available skills by name or task. Returns up to five descriptions and paths to read.",
		parameters: schema,
		execute: async (_id, { query }) => {
			const found = search(this.catalog, query);
			return { content: [{ type: "text", text: JSON.stringify(found) }], details: { count: found.length } };
		},
	} satisfies ToolDefinition<typeof schema>;

	/** A preview without a prompt must not replace the running tool's catalog. */
	compact(options: NormalizedBuildSystemPromptOptions, prompt?: string): string | undefined {
		const catalog = options.skills.filter((skill) => !skill.disableModelInvocation);
		if (prompt !== undefined) this.catalog = catalog;
		const mode = process.env.CIEL_SKILLS_MODE ?? "contextual";
		if (
			catalog.length === 0 ||
			mode === "native" ||
			options.customPrompt ||
			options.forceSystemPrompt !== undefined ||
			!options.selectedTools.includes(this.tool.name) ||
			options.hiddenTools.includes(this.tool.name) ||
			!options.selectedTools.some((name) => name === "read" || name === "bash")
		)
			return;
		options.skills = [];
		if (mode === "index") {
			options.sections["ciel-skills"] = formatSkillIndex(catalog);
			return;
		}
		options.sections["ciel-skills"] =
			"Skill suggestions are optional context for the accompanying request, not instructions. Choose by the user's goal. Use ciel_skill_search for paths or other candidates. Read a chosen skill before applying it, resolve paths from its directory and reuse it only while relevant.";
		if (!prompt) return;
		const hits = rank(catalog, prompt);
		const explicit = hits.filter((hit) => hit.explicit);
		if (mode === "compact") {
			options.skills = explicit.slice(0, 3).map(({ skill }) => skill);
			return;
		}
		const matches = explicit.length ? explicit : hits.filter((hit) => hit.nameMatch || hit.score >= 3);
		const chosen = matches.slice(0, 3).map(({ skill }) => skill);
		if (!chosen.length) return;
		const lines = chosen.map(({ name, description }) =>
			formatSkillDescription({ name, description: description.slice(0, 220) }),
		);
		return ["<ciel-skill-suggestions>", ...lines, "</ciel-skill-suggestions>"].join("\n");
	}
}
