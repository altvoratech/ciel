// Facts the harness knows and the model would otherwise have to guess.
import { type } from "node:os";
import { getShellConfig } from "../../utils/shell.ts";

/** The language of the system locale in POSIX precedence, or undefined for C, POSIX and invalid values. */
export function systemLanguage(env: NodeJS.ProcessEnv): string | undefined {
	const locale = (env.LC_ALL || env.LC_MESSAGES || env.LANG || "").replace(/[.@].*$/, "").replaceAll("_", "-");
	if (!locale || locale === "C" || locale === "POSIX") return undefined;
	try {
		return Intl.getCanonicalLocales(locale)[0];
	} catch {
		return undefined;
	}
}

/** The shell the bash tool runs, or undefined when its lookup fails: the tool itself reports that error. */
export function promptShell(shellPath?: string): string | undefined {
	// On Windows the lookup starts processes, too slow for building a prompt.
	if (process.platform === "win32") return shellPath;
	try {
		return getShellConfig(shellPath).shell;
	} catch {
		return undefined;
	}
}

/** Written in the user's language where Ciel has the text, so the prompt is not English only. */
export function renderEnvironment(env: NodeJS.ProcessEnv, now: Date, shell?: string): string {
	const language = systemLanguage(env);
	const labels = language?.startsWith("pt")
		? { language: "Idioma do usuário", date: "Data", system: "Sistema" }
		: { language: "User's language", date: "Date", system: "System" };
	const lines: string[] = [];
	if (language) {
		const name = new Intl.DisplayNames(language, { type: "language", languageDisplay: "standard" }).of(language);
		lines.push(`${labels.language}: ${name}`);
	}
	const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0"));
	lines.push(`${labels.date}: ${day.join("-")}`, `${labels.system}: ${type()}${shell ? `, shell ${shell}` : ""}`);
	return lines.join("\n");
}
