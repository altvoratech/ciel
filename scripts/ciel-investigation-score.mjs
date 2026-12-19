// Only the contents of successful results and the paths actually read count as observations.
export function collectEvidence(results, args) {
	return results.filter(m => !m.isError && m.toolName !== "ciel_delegate" && m.toolName !== "subagent").map(m => {
		const text = m.content.filter(block => block.type === "text").map(block => block.text).join("\n");
		const path = args.get(m.toolCallId)?.path;
		return { tool: m.toolName, path, text, read: m.toolName === "read" && text.length > 0 };
	});
}

const files = /(?:[\w.-]+\/)*(?:[\w-]+(?:\.[\w-]+)*\.(?:go|ts|rs|json|md)|Makefile)\b/g;

// A check for specific, falsifiable claims. Free-form answers still need human review.
export function scoreAnswer({ expect, claims }, evidence, answer) {
	const missing = expect.filter(item => !evidence.includes(item));
	const omissions = claims.filter(pattern => !pattern.test(answer)).map(pattern => pattern.source);
	const unsupported = new Set();
	const observed = evidence.match(files) ?? [];
	for (const file of answer.match(files) ?? []) {
		if (!observed.some(path => path === file || path.endsWith(`/${file}`))) unsupported.add(file);
	}
	// None of these scenarios offers a shell or a test runner.
	if (/(?:testes|checks?|verificações|make check|go vet|npm run check).{0,40}\b(?:passaram|passou|falharam|falhou|passed|failed|ok)\b/i.test(answer)
		|| /(?<!não )\b(?:rodei|executei)\s+(?:os\s+)?`?(?:testes|checks?|verificações|make check|go vet|npm run check)\b/i.test(answer)) {
		unsupported.add("test verdict");
	}
	if (/ciel-bash-view.{0,35}(?:persistente|permanece ativo)/i.test(answer)) unsupported.add("persistent bash viewer");
	if (/\bGo\b(?!.{0,12}\bnão\b).{0,16}(?:grava|escreve).{0,20}JSONL/i.test(answer)) unsupported.add("Go session writer");
	return { missing, omissions, unsupported: [...unsupported] };
}
