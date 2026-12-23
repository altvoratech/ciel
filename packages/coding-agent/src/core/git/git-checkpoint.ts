import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, getPackageDir } from "../../config.ts";
import type { ExtensionUIContext } from "../extensions/types.ts";
import { GitBlockedError, type GitRunner, GitUnavailableError, isProtectedPath } from "./git-runner.ts";

interface FileState {
	data: Buffer;
	executable: boolean;
	/** Permission bits. For a clean blob, what Git would create. */
	mode: number;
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

/** Writes restored files. Each call is reviewed by the policy; a refusal throws `GitBlockedError`. */
export interface CheckpointFiles {
	/** Create missing parent directories, write `content` and set the permission bits `mode`. */
	write(path: string, content: Buffer, mode: number): Promise<void>;
	remove(path: string): Promise<void>;
}

/** The directory is not inside a Git repository: nothing to checkpoint, and nothing to report. */
class NotRepositoryError extends Error {}

const fileLimit = 16 * 1024 * 1024;
// The checkpoint reads Git with the repository's configuration only, and never touches the real index.
const isolation = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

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
	return !isProtectedPath(path);
}

// A removed directory has no file in it. Anything else that is not a plain directory, such as a
// symlink (even a dangling one) in place of it or of one of its parents, is never followed.
async function directoryExists(dir: string): Promise<boolean> {
	for (let current = dir; ; current = dirname(current)) {
		const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (!stat) continue;
		if (!stat.isDirectory() || (await realpath(current)) !== current) throw new Error("Unsafe directory");
		return current === dir;
	}
}

async function read(path: string): Promise<State> {
	// Never follow a replacement directory, symlink or hard link into another file.
	if (!(await directoryExists(dirname(path)))) return undefined;
	const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!stat) return undefined;
	if (!stat.isFile() || stat.nlink !== 1 || stat.size > fileLimit) throw new Error("Unsupported file");
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		return { data: await file.readFile(), executable: !!(stat.mode & 0o100), mode: stat.mode & 0o777 };
	} finally {
		await file.close();
	}
}

// Keep only deviations from the index in memory. Unchanged blobs can be read
// from Git at fork time, but only while HEAD and the staged entries still match.
async function snapshot(cwd: string, git: GitRunner, signal: AbortSignal, base?: Snapshot): Promise<Snapshot> {
	const located = await git
		.read(["-C", cwd, "rev-parse", "--show-toplevel", "--absolute-git-dir"], signal, { env: isolation })
		.catch((error: unknown) => {
			if (error instanceof GitUnavailableError) throw new NotRepositoryError();
			throw error;
		});
	const [top, gitDir, ...extra] = located.split("\n");
	if (extra.length) throw new Error("Expected Git root");
	// The session may run in a subdirectory: the checkpoint covers the whole repository.
	const root = await realpath(top);
	const dir = await mkdtemp(join(tmpdir(), "ciel-checkpoint-"));
	const indexPath = join(dir, "index");
	const env = { ...isolation, GIT_INDEX_FILE: indexPath };
	const query = (args: string[]) => git.read(["-C", root, ...args], signal, { env, maxBytes: fileLimit });
	const bytes = (args: string[]) => git.bytes(["-C", root, ...args], signal, { env, maxBytes: fileLimit });
	try {
		// A repository without staged files has no index yet: Git reads a missing index file as empty.
		await copyFile(join(gitDir, "index"), indexPath).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		// Even a read-only diff can execute a repository's filter driver.
		if ((await query(["config", "--name-only", "--list"])).match(/^filter\..*\.(process|clean|smudge)$/im))
			throw new Error("External Git filters");
		const [head, branch, ...rows] = (
			await query([
				"status",
				"--porcelain=v2",
				"--branch",
				"--untracked-files=no",
				"--ignore-submodules=all",
				"--no-renames",
				"-z",
			])
		).split("\0");
		const entries = await bytes(["ls-files", "-v", "--stage", "-z"]);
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
		let total = 0;
		for (const name of dirty) {
			signal.throwIfAborted();
			const executable = tracked.get(name);
			if (executable === undefined) continue;
			const current = await read(join(root, name));
			total += current?.data.length ?? 0;
			result.files.set(name, current);
			if (base && !base.files.has(name)) {
				// A global filter (e.g. LFS) may be unavailable in the isolated Git environment.
				const attr = await query(["check-attr", "-z", "filter", "--", name]);
				if (attr.split("\0")[2] !== "unspecified") throw new Error("Filtered file");
				const data = await bytes(["cat-file", "--filters", `:${name}`]);
				total += data.length;
				base.files.set(name, { data, executable, mode: executable ? 0o755 : 0o644 });
			}
			if (total > 64 * 1024 * 1024) throw new Error("Checkpoint too large");
		}
		result.bytes = total;
		return result;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export class GitCheckpoints {
	private readonly entries = new Map<string, Snapshot>();
	private bytes = 0;
	// A failure that persists would otherwise warn on every message.
	private warned?: string;

	/** Remember the working tree before a user message. A tree that cannot be remembered is reported through `ui`. */
	async capture(
		cwd: string,
		entryId: string,
		ui: Pick<ExtensionUIContext, "notify">,
		git: GitRunner,
		signal: AbortSignal,
	): Promise<void> {
		if (signal.aborted || this.entries.has(entryId)) return;
		let saved: Snapshot;
		try {
			saved = await snapshot(cwd, git, signal);
		} catch (error) {
			if (signal.aborted || error instanceof NotRepositoryError) return;
			const reason = error instanceof Error ? error.message : String(error);
			if (reason !== this.warned) {
				this.warned = reason;
				ui.notify(
					`Os arquivos não puderam ser guardados para restauração (${reason}). Esta mensagem não terá ponto de restauração.`,
					"warning",
				);
			}
			return;
		}
		this.warned = undefined;
		if (signal.aborted || this.entries.has(entryId)) return;
		this.entries.set(entryId, saved);
		this.bytes += saved.bytes;
		// Dirty worktrees can otherwise retain another copy of the same large files every turn.
		for (const [id, entry] of this.entries) {
			if (this.entries.size <= 64 && this.bytes <= 128 * 1024 * 1024) break;
			this.entries.delete(id);
			this.bytes -= entry.bytes;
		}
	}

	/** Offer, file by file, to restore the working tree to its state before the message. `signal` ends the offer. */
	async offer(
		cwd: string,
		entryId: string,
		ui: ExtensionUIContext,
		git: GitRunner,
		files: CheckpointFiles,
		signal: AbortSignal,
	): Promise<void> {
		const saved = this.entries.get(entryId);
		if (!saved) return;
		// Materialize clean blobs only for this offer, never mutate the saved checkpoint.
		const base = { ...saved, files: new Map(saved.files) };
		let restored = 0;
		try {
			const current = await snapshot(cwd, git, signal, base);
			const selected: string[] = [];
			for (const [name, state] of current.files) {
				signal.throwIfAborted();
				const target = base.files.get(name);
				if (equal(target, state)) continue;
				const action = !target ? "Remover" : state ? "Sobrescrever" : "Recriar";
				const label = JSON.stringify(name).replace(/[\p{Cc}\p{Cf}]/gu, "?");
				const confirmed = await ui.confirm(
					"Restaurar arquivo ao estado anterior à mensagem?",
					`${action} ${label} na árvore de trabalho? Isso pode descartar alterações de outras pessoas. O índice e arquivos não rastreados serão preservados.`,
					{ signal },
				);
				if (confirmed === true) selected.push(name);
			}
			signal.throwIfAborted();
			if (!selected.length) return;
			const checked = await snapshot(cwd, git, signal, base);
			for (const name of selected) {
				if (!checked.files.has(name) || !equal(current.files.get(name), checked.files.get(name)))
					throw new Error("File changed");
			}
			for (const name of selected) {
				signal.throwIfAborted();
				const path = join(base.root, name);
				const state = current.files.get(name);
				if (!equal(state, await read(path))) throw new Error("File changed");
				const target = base.files.get(name);
				try {
					if (!target) await files.remove(path);
					else {
						// Keep the permissions of a file that exists; a recreated file gets what Git would create.
						const mode = state ? (target.executable ? state.mode | 0o111 : state.mode & ~0o111) : target.mode;
						await files.write(path, target.data, mode);
					}
				} catch (error) {
					signal.throwIfAborted();
					if (!(error instanceof GitBlockedError)) throw error;
					ui.notify(`Arquivo não restaurado: ${JSON.stringify(name)}. ${error.message}`, "warning");
					continue;
				}
				restored++;
			}
			if (restored) ui.notify(`Arquivos restaurados: ${restored}.`, "info");
		} catch {
			if (signal.aborted) {
				if (restored) ui.notify(`Restauração interrompida após ${restored} arquivo(s).`, "warning");
				return;
			}
			ui.notify(
				"Restauração interrompida. Confira o estado do Git e dos arquivos antes de tentar novamente.",
				"warning",
			);
		}
	}
}
