import { describe, expect, it } from "vitest";
import { renderEnvironment, systemLanguage } from "../src/core/prompts/environment.ts";
import { buildSystemPrompt } from "../src/core/prompts/system-prompt.ts";

describe("systemLanguage", () => {
	it.each([
		[{ LANG: "pt_BR.UTF-8" }, "pt-BR"],
		[{ LANG: "pt_BR.UTF-8", LC_ALL: "en_US.UTF-8" }, "en-US"],
		[{ LANG: "pt_BR.UTF-8", LC_MESSAGES: "es_ES" }, "es-ES"],
		[{ LANG: "pt_BR.UTF-8", LC_ALL: "" }, "pt-BR"],
		[{ LANG: "de_DE@euro" }, "de-DE"],
		[{ LANG: "C.UTF-8" }, undefined],
		[{ LANG: "POSIX" }, undefined],
		[{ LANG: "not a locale" }, undefined],
		[{}, undefined],
	])("reads %j as %s", (env, expected) => {
		expect(systemLanguage(env)).toBe(expected);
	});
});

describe("renderEnvironment", () => {
	const now = new Date(2026, 11, 5, 23, 59);

	it("states the language in that language, with the local date and the tool's shell", () => {
		const text = renderEnvironment({ LANG: "pt_BR.UTF-8" }, now, "/bin/bash");
		expect(text).toMatch(
			/^Idioma do usuário: português \(Brasil\)\nData: 2026-12-05\nSistema: \S+, shell \/bin\/bash$/,
		);
		expect(renderEnvironment({ LANG: "en_US.UTF-8" }, now)).toMatch(/^User's language: English \(United States\)\n/);
	});

	it("omits the language when the system does not define one", () => {
		expect(renderEnvironment({ LANG: "C" }, now)).toMatch(/^Date: 2026-12-05\nSystem: \S+$/);
	});

	it("is a reserved prompt section after the working directory", () => {
		expect(buildSystemPrompt({ cwd: "/tmp", customPrompt: "Exact.", environment: "Data: hoje" })).toBe(
			"Exact.\n\n<cwd>\n/tmp\n</cwd>\n\n<environment>\nData: hoje\n</environment>",
		);
		expect(() => buildSystemPrompt({ cwd: "/tmp", sections: { environment: "x" } })).toThrow(/section name/);
	});
});
