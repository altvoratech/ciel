// Git for session features that are not tool calls (merge review, checkpoints). Reads are safe queries; changes pass the policy first.
import type { Executor } from "../execution/executor.ts";

const readLimit = 1024 * 1024;
const readTimeoutMs = 15000;
const fetchTimeoutMs = 60000;
// Repository configuration must not run code (hooks, fsmonitor) on behalf of the session.
const gitOptions = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
export type GitReadOptions = {
	/** Added to the query's environment, for example a temporary `GIT_INDEX_FILE`. */
	env?: Record<string, string>;
	/** Largest accepted output (stdout and stderr together). Default 1 MiB. */
	maxBytes?: number;
};

export type GitRunner = {
	/** Run a Git query and return stdout without its last newline. Throws on a non-zero exit. */
	read(args: string[], signal: AbortSignal, options?: GitReadOptions): Promise<string>;
	/** Like `read`, for output that is not text (file contents): the bytes are returned as they are. */
	bytes(args: string[], signal: AbortSignal, options?: GitReadOptions): Promise<Buffer>;
	/**
	 * Run a Git command that may change the repository or use the network. `command` is what the policy reviews.
	 * `signal` governs the policy review (an approval dialog it opens can be dismissed by it). `run` governs the
	 * process and defaults to `signal`; pass a signal that is never aborted for a merge, which must not be cut halfway.
	 * Returns the exit code.
	 */
	change(command: string, args: string[], signal: AbortSignal, run?: AbortSignal): Promise<number>;
};

/** The policy refused a Git command. `message` is the policy's reason. */
export class GitBlockedError extends Error {}

/** A Git query exited with a non-zero status, for example outside a repository. */
export class GitUnavailableError extends Error {
	constructor() {
		super("Git unavailable");
	}
}

/** Returns the reason a command is refused, or undefined when it may run. */
export type GitPolicyCheck = (command: string, signal: AbortSignal) => Promise<string | undefined>;

// An environment file has `env` as a whole dot-separated word after a dot: .env, .env.local,
// prod.env, app.env.local. Templates and source code that loads variables are not secrets.
const envFile = /^(?:[^/]*\.)env(?:\.[^/]*)?$|^\.envrc$/;
const envTemplate = /\.(?:example|sample|template)$/;
const envCode = /\.(?:[cm]?[jt]sx?|go|py|rs|rb|java|kt|php|cs|swift|sh)$/;

/**
 * Whether a component of `path` names Git metadata, dependencies or an environment file. The same rule as the
 * Go policy (`protectedPath` in go/internal/policy/project.go): per component, ignoring case.
 */
export function isProtectedPath(path: string): boolean {
	return path.split("/").some((component) => {
		const part = component.toLowerCase();
		return (
			part === ".git" ||
			part === "node_modules" ||
			(envFile.test(part) && !envTemplate.test(part) && !envCode.test(part))
		);
	});
}

/** The shell command text of `git <args>`, as the policy sees it. */
export function gitCommand(args: string[]): string {
	return ["git", ...args]
		.map((arg) => (/^[\w@%+=:,./^{}-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`))
		.join(" ");
}

export function createGitRunner(executor: Pick<Executor, "run">, cwd: string, check: GitPolicyCheck): GitRunner {
	const baseEnv: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: process.env.HOME,
		SystemRoot: process.env.SystemRoot,
		// User configuration (identity, credential helpers) may live under XDG_CONFIG_HOME or a GIT_CONFIG_GLOBAL file.
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
		LC_ALL: "C",
		GIT_NO_LAZY_FETCH: "1",
	};
	const bytes: GitRunner["bytes"] = async (args, signal, options) => {
		signal.throwIfAborted();
		const chunks: Buffer[] = [];
		const limit = new AbortController();
		const maxBytes = options?.maxBytes ?? readLimit;
		let size = 0;
		const code = await executor.run(
			["git", "--no-pager", "--no-optional-locks", ...gitOptions, ...args],
			cwd,
			{ ...baseEnv, ...options?.env, GIT_ALLOW_PROTOCOL: "" },
			(data, stream) => {
				size += data.length;
				if (size > maxBytes) limit.abort();
				else if (stream === "stdout") chunks.push(data);
			},
			AbortSignal.any([signal, limit.signal, AbortSignal.timeout(readTimeoutMs)]),
		);
		signal.throwIfAborted();
		limit.signal.throwIfAborted();
		if (code !== 0) throw new GitUnavailableError();
		return Buffer.concat(chunks);
	};
	const read: GitRunner["read"] = async (args, signal, options) =>
		(await bytes(args, signal, options)).toString().replace(/\n$/, "");
	// `config --get` exits 1 when the key is unset; that is the answer "no", not an error.
	const hasSshCommand = async (signal: AbortSignal): Promise<boolean> => {
		try {
			return (await read(["config", "--get", "core.sshCommand"], signal)) !== "";
		} catch (error) {
			if (error instanceof GitUnavailableError) return false;
			throw error;
		}
	};
	return {
		bytes,
		read,
		async change(command, args, signal, run = signal) {
			signal.throwIfAborted();
			const reason = await check(command, signal);
			signal.throwIfAborted();
			if (reason !== undefined) throw new GitBlockedError(reason);
			// Network changes keep the user's environment (credential helpers, askpass, tokens, proxies), as `git` run by hand would.
			const env: NodeJS.ProcessEnv = { ...process.env, ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
			// An explicit GIT_SSH_COMMAND wins. A repository's core.sshCommand (for example a per-remote key) also wins
			// over the batch default, because an environment variable would override it.
			if (process.env.GIT_SSH_COMMAND === undefined && !(await hasSshCommand(signal)))
				env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
			// A fetch may stall on the network. A merge or abort changes the tree and is never timed out.
			const stop = args[0] === "fetch" ? AbortSignal.any([run, AbortSignal.timeout(fetchTimeoutMs)]) : run;
			return executor.run(["git", "--no-pager", ...gitOptions, ...args], cwd, env, () => {}, stop);
		},
	};
}
