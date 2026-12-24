// Advisory only: never change the tool result or evaluate a command from the transcript.
export function bashFailure(command: unknown, text: string) {
	const status = /\n\nCommand exited with code (\d+)$/.exec(text);
	if (!status) return undefined;
	const output = text.slice(0, status.index);
	if (status[1] === "127") return "bash-command";
	if (
		/no such file or directory|not a directory|arquivo ou diretório inexistente|não é um diretório|\bENOENT\b/i.test(
			output,
		)
	)
		return "paths";
	if (
		/^[ \t]*(?:\S+:[ \t]+)?(?:usage|uso|utilização):|(?:unknown|invalid|unrecognized) option\b|opção (?:inválida|desconhecida)/im.test(
			output,
		)
	)
		return "bash-usage";
	if (typeof command !== "string") return undefined;
	// A quoted alternation is part of the pattern, but a pipeline can report another command's status.
	if (status[1] === "1" && output === "(no output)" && /^\s*(?:rg|grep)\s+/.test(command)) {
		const literal = command.replace(/'[^']*'|"(?:\\.|[^"\\$`])*"/g, "arg");
		if (!/[\n;&|<>`$()'"\\]/.test(literal)) return "empty";
	}
	if (
		/^\s*(?:npm|npx|pnpm|yarn|bun|bunx)\s+(?:(?:run|exec|x|--no-install)\s+)?(?:check|lint|test|build|typecheck|eslint|prettier)\b/.test(
			command,
		)
	)
		return "bash-check";
	return undefined;
}
