import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, open, realpath, rm, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { CONFIG_DIR_NAME, getAgentDir, getPackageDir } from "../config.ts";
import type { ExtensionUIContext } from "./extensions/types.ts";

interface FileState {
	data: Buffer;
	executable: boolean;
}

type State = FileState | undefined;
interface Snapshot {
	root: string;
	head: string;
	branch: string;
	index: string;
	files: Map<string, State>;
	bytes: number;
}

function equal(a: State, b: State): boolean {
	return a === b || (!!a && !!b && a.executable === b.executable && a.data.equals(b.data));
}

async function exclusions(root: string): Promise<string[]> {
	const paths = [resolve(getAgentDir()), join(homedir(), CONFIG_DIR_NAME, "agent")];
	const source = await realpath(resolve(getPackageDir(), "../.."));
	if (source !== root) paths.push(source);
	for (const path of [...paths]) {
		try {
			paths.push(await realpath(path));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return paths;
}

function allowed(root: string, name: string, excluded: string[]): boolean {
	const path = resolve(root, name);
	if (path !== root + sep + name || excluded.some((dir) => path === dir || path.startsWith(dir + sep))) return false;
	return !path.split(sep).some((part) => part === ".git" || part === "node_modules" || part.includes(".env"));
}

async function read(path: string): Promise<State> {
	// Never follow a replacement directory, symlink or hard link into another file.
	if ((await realpath(dirname(path))) !== dirname(path)) throw new Error("Unsafe directory");
	const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!stat) return undefined;
	if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error("Unsupported file");
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		return { data: await file.readFile(), executable: !!(stat.mode & 0o100) };
	} finally {
		await file.close();
	}
}

// Keep only deviations from the index in memory. Unchanged blobs can be read
// from Git at fork time, but only while HEAD and the staged entries still match.
async function snapshot(cwd: string, base?: Snapshot, signal?: AbortSignal): Promise<Snapshot> {
	const root = await realpath(cwd);
	const dir = await mkdtemp(join(tmpdir(), "ciel-checkpoint-"));
	const indexPath = join(dir, "index");
	const git = async (...args: string[]) => {
		const { stdout } = await promisify(execFile)(
			"git",
			["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH,
					GIT_INDEX_FILE: indexPath,
					GIT_ALLOW_PROTOCOL: "",
					GIT_NO_LAZY_FETCH: "1",
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
				},
				signal,
				timeout: 10000,
				encoding: "buffer",
				maxBuffer: 16 * 1024 * 1024,
			},
		);
		return stdout;
	};
	try {
		const [top, gitDir, ...extra] = (await git("rev-parse", "--show-toplevel", "--absolute-git-dir"))
			.toString()
			.split("\n");
		if (root !== top || extra.length !== 1) throw new Error("Expected Git root");
		await copyFile(join(gitDir, "index"), indexPath);
		// Even a read-only diff can execute a repository's filter driver.
		if ((await git("config", "--name-only", "--list")).toString().match(/^filter\..*\.(process|clean|smudge)$/im))
			throw new Error("External Git filters");
		const [head, branch, ...rows] = (
			await git(
				"status",
				"--porcelain=v2",
				"--branch",
				"--untracked-files=no",
				"--ignore-submodules=all",
				"--no-renames",
				"-z",
			)
		)
			.toString()
			.split("\0");
		const entries = await git("ls-files", "-v", "--stage", "-z");
		const index = createHash("sha256").update(entries).digest("hex");
		const result: Snapshot = { root, head, branch, index, files: new Map(), bytes: 0 };
		if (base && (base.root !== root || base.index !== index || base.head !== head || base.branch !== branch))
			throw new Error("Git state changed");
		const excluded = await exclusions(root);
		const tracked = new Map<string, boolean>();
		for (const row of new TextDecoder("utf-8", { fatal: true }).decode(entries).split("\0")) {
			const match = /^H (100644|100755) [a-f0-9]+ 0\t(.+)$/s.exec(row);
			if (match && allowed(root, match[2], excluded)) tracked.set(match[2], match[1] === "100755");
		}
		// Porcelain v2 ordinary entries: 1 XY sub mH mI mW hH hI path.
		// Only Y describes changes relative to the index. Never include unmerged entries.
		const dirty = new Set(base?.files.keys());
		for (const row of rows) {
			const match = /^1 .[^.] (?:\S+ ){6}(.+)$/s.exec(row);
			if (match) dirty.add(match[1]);
		}
		let bytes = 0;
		for (const name of dirty) {
			signal?.throwIfAborted();
			if (!tracked.has(name)) continue;
			const current = await read(join(root, name));
			bytes += current?.data.length ?? 0;
			result.files.set(name, current);
			if (base && !base.files.has(name)) {
				// A global filter (e.g. LFS) may be unavailable in the isolated Git environment.
				const attr = await git("check-attr", "-z", "filter", "--", name);
				if (attr.toString().split("\0")[2] !== "unspecified") throw new Error("Filtered file");
				const data = await git("cat-file", "--filters", `:${name}`);
				bytes += data.length;
				base.files.set(name, { data, executable: tracked.get(name)! });
			}
			if (bytes > 64 * 1024 * 1024) throw new Error("Checkpoint too large");
		}
		result.bytes = bytes;
		return result;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export class GitCheckpoints {
	private readonly entries = new Map<string, Snapshot>();
	private bytes = 0;

	async capture(cwd: string, entryId: string, signal?: AbortSignal): Promise<void> {
		if (signal?.aborted || this.entries.has(entryId)) return;
		const saved = await snapshot(cwd, undefined, signal).catch(() => undefined);
		if (!saved || signal?.aborted || this.entries.has(entryId)) return;
		this.entries.set(entryId, saved);
		this.bytes += saved.bytes;
		// Dirty worktrees can otherwise retain another copy of the same large files every turn.
		for (const [id, entry] of this.entries) {
			if (this.entries.size <= 64 && this.bytes <= 128 * 1024 * 1024) break;
			this.entries.delete(id);
			this.bytes -= entry.bytes;
		}
	}

	async offer(cwd: string, entryId: string, ui: ExtensionUIContext): Promise<void> {
		const saved = this.entries.get(entryId);
		if (!saved) return;
		// Materialize clean blobs only for this offer, never mutate the saved checkpoint.
		const base = { ...saved, files: new Map(saved.files) };
		try {
			const current = await snapshot(cwd, base);
			const selected: string[] = [];
			for (const [name, state] of current.files) {
				const target = base.files.get(name);
				if (equal(target, state)) continue;
				const action = !target ? "Remover" : state ? "Sobrescrever" : "Recriar";
				const label = JSON.stringify(name).replace(/[\p{Cc}\p{Cf}]/gu, "?");
				if (
					(await ui.confirm(
						"Restaurar arquivo ao estado anterior à mensagem?",
						`${action} ${label} na árvore de trabalho? Isso pode descartar alterações de outras pessoas. O índice e arquivos não rastreados serão preservados.`,
					)) === true
				)
					selected.push(name);
			}
			if (!selected.length) return;
			const checked = await snapshot(cwd, base);
			for (const name of selected) {
				if (!checked.files.has(name) || !equal(current.files.get(name), checked.files.get(name)))
					throw new Error("File changed");
			}
			for (const name of selected) {
				const path = join(base.root, name);
				const state = current.files.get(name);
				if (!equal(state, await read(path))) throw new Error("File changed");
				const target = base.files.get(name);
				if (!target) {
					await unlink(path);
					continue;
				}
				const flags =
					constants.O_WRONLY | constants.O_NOFOLLOW | (state ? 0 : constants.O_CREAT | constants.O_EXCL);
				const file = await open(path, flags);
				try {
					const stat = await file.stat();
					if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe file");
					await file.writeFile(target.data);
					await file.truncate(target.data.length);
					if (target.executable !== !!(stat.mode & 0o100))
						await file.chmod(target.executable ? stat.mode | 0o111 : stat.mode & ~0o111);
				} finally {
					await file.close();
				}
			}
			ui.notify(`Arquivos restaurados: ${selected.length}.`, "info");
		} catch {
			ui.notify(
				"Restauração interrompida. Confira o estado do Git e dos arquivos antes de tentar novamente.",
				"warning",
			);
		}
	}
}
