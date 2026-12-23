// Read-only Git inventory for /ciel mudancas. Checkpoints belong to the active branch.
import type { Executor } from "../execution/executor.ts";
import type { SessionManager } from "../session/session-manager.ts";

const checkpoint = "ciel-git-checkpoint";
const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function previous(manager: SessionManager, cwd: string, ref: string): string | undefined {
	for (const entry of manager.getBranch().reverse()) {
		if (entry.type !== "custom" || entry.customType !== checkpoint) continue;
		const data: unknown = entry.data;
		if (
			data &&
			typeof data === "object" &&
			"cwd" in data &&
			data.cwd === cwd &&
			"ref" in data &&
			data.ref === ref &&
			"head" in data &&
			typeof data.head === "string" &&
			hash.test(data.head)
		)
			return data.head;
	}
	return undefined;
}

function display(text: string): string {
	return JSON.stringify(text.slice(0, 220)).replace(/[\p{Cc}\p{Cf}]/gu, "?");
}

export async function inventory(executor: Executor, manager: SessionManager, cwd: string, signal: AbortSignal) {
	let bytes = 0;
	const git = async (args: string[], allowMissing = false) => {
		const chunks: Buffer[] = [];
		const limit = new AbortController();
		const code = await executor.run(
			[
				"git",
				"--no-pager",
				"--no-optional-locks",
				"-c",
				"core.fsmonitor=false",
				"-c",
				"core.hooksPath=/dev/null",
				...args,
			],
			cwd,
			{
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				SystemRoot: process.env.SystemRoot,
				LC_ALL: "C",
				GIT_NO_LAZY_FETCH: "1",
				GIT_ALLOW_PROTOCOL: "",
			},
			(data, stream) => {
				bytes += data.length;
				if (bytes > 128 * 1024) limit.abort();
				else if (stream === "stdout") chunks.push(data);
			},
			AbortSignal.any([signal, limit.signal]),
		);
		signal.throwIfAborted();
		limit.signal.throwIfAborted();
		if (allowMissing && code === 1) return "";
		if (code !== 0) throw new Error("Git unavailable");
		return Buffer.concat(chunks).toString();
	};
	if ((await git(["rev-parse", "--show-prefix"])) !== "\n") throw new Error("Expected repository root");
	const head = (await git(["rev-parse", "--verify", "-q", "HEAD"], true)).trim();
	const ref = (await git(["symbolic-ref", "-q", "HEAD"], true)).trim();
	const base = previous(manager, cwd, ref);
	const lines = [
		`Resumo Git · ${display(ref.replace(/^refs\/heads\//, "") || "HEAD destacado")} · ${head.slice(0, 12) || "sem commits"}`,
	];
	const context = [
		`Git inventory · ${display(ref.replace(/^refs\/heads\//, "") || "detached HEAD")} · ${head.slice(0, 12) || "no commits"}`,
	];
	const add = (pt: string, en: string, suffix = "") => {
		lines.push(pt + suffix);
		context.push(en + suffix);
	};
	const summary = (pt: string, en: string, paths: string[]) => {
		add(
			pt,
			en,
			` (${paths.length}): ${paths.slice(0, 12).map(display).join(", ") || "—"}${paths.length > 12 ? ", …" : ""}`,
		);
	};
	if (base && base === head) add("HEAD não mudou desde o checkpoint.", "HEAD unchanged since checkpoint.");
	else if (
		base &&
		hash.test(head) &&
		(await git(["merge-base", base, head], true).then(
			(s) => s.trim() === base,
			() => false,
		))
	) {
		const commits = (await git(["log", "--no-show-signature", "--format=%h %s", "-21", `${base}..${head}`]))
			.trimEnd()
			.split("\n");
		add(
			"Commits desde o checkpoint:",
			"Commits since checkpoint:",
			`\n${commits.slice(0, 20).map(display).join("\n")}`,
		);
		if (commits.length > 20) add("(mostrando os 20 mais recentes)", "(showing the latest 20)");
		const paths = await git([
			"diff",
			"--name-only",
			"-z",
			"--no-ext-diff",
			"--no-textconv",
			"--no-renames",
			"--ignore-submodules=all",
			base,
			head,
			"--",
		]);
		summary(
			"Arquivos alterados entre os commits",
			"Files changed between commits",
			paths.split("\0").filter(Boolean),
		);
	} else {
		add(
			"Sem checkpoint comparável: não é possível datar as mudanças locais.",
			"No comparable checkpoint; local changes cannot be dated.",
		);
		if (hash.test(head))
			add(
				"Último commit: ",
				"Latest commit: ",
				display((await git(["log", "-1", "--no-show-signature", "--format=%h %s", head])).trim()),
			);
	}
	// git status can launch clean filters supplied by repository configuration.
	if (await git(["config", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$"], true)) {
		add(
			"Estado local não consultado: há filtros Git externos configurados.",
			"Local status skipped: external Git filters configured.",
		);
	} else {
		const rows = (
			await git([
				"status",
				"--porcelain=v1",
				"-z",
				"--no-renames",
				"--untracked-files=normal",
				"--ignore-submodules=all",
			])
		)
			.split("\0")
			.filter(Boolean);
		summary(
			"No índice",
			"Staged",
			rows.filter((s) => s[0] !== " " && s[0] !== "?").map((s) => s.slice(3)),
		);
		summary(
			"Fora do índice",
			"Unstaged",
			rows.filter((s) => s[1] !== " " && s[1] !== "?").map((s) => s.slice(3)),
		);
		summary(
			"Não rastreados",
			"Untracked",
			rows.filter((s) => s.startsWith("??")).map((s) => s.slice(3)),
		);
		add(
			"Estado local atual; sem atribuição de autoria ou horário. Submódulos não inspecionados.",
			"Current local state; no attribution or timestamps. Submodules not inspected.",
		);
	}
	signal.throwIfAborted();
	if (base !== head && hash.test(head)) manager.appendCustomEntry(checkpoint, { cwd, ref, head });
	return { content: lines.join("\n"), details: { modelText: context.join("\n") } };
}
