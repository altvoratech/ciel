import { describe, expect, it, vi } from "vitest";
import type { Executor } from "../src/core/execution/executor.ts";
import {
	createGitRunner,
	GitBlockedError,
	type GitPolicyCheck,
	gitCommand,
	isProtectedPath,
} from "../src/core/git/git-runner.ts";

type Run = Executor["run"];

function fakeExecutor(code = 0, stdout = "out\n") {
	const run = vi.fn<Run>(async (_argv, _cwd, _env, output) => {
		output(Buffer.from(stdout), "stdout");
		return code;
	});
	return { run };
}

describe("createGitRunner", () => {
	it("reads with hooks and fsmonitor off, without optional locks, and drops the final newline", async () => {
		const executor = fakeExecutor();
		const check = vi.fn();
		const git = createGitRunner(executor, "/repo/sub", check);
		expect(await git.read(["rev-parse", "HEAD"], new AbortController().signal)).toBe("out");
		const [argv, cwd, env] = executor.run.mock.calls[0];
		expect(argv).toEqual([
			"git",
			"--no-pager",
			"--no-optional-locks",
			"-c",
			"core.fsmonitor=false",
			"-c",
			"core.hooksPath=/dev/null",
			"rev-parse",
			"HEAD",
		]);
		expect(cwd).toBe("/repo/sub");
		expect(env.GIT_ALLOW_PROTOCOL).toBe("");
		expect(check).not.toHaveBeenCalled();
	});

	it("adds the caller's environment, caps the output at the caller's limit and returns bytes untouched", async () => {
		const executor = fakeExecutor(0, "data\n");
		const git = createGitRunner(executor, "/repo", vi.fn());
		const signal = new AbortController().signal;
		expect(await git.bytes(["cat-file", "blob"], signal, { env: { GIT_INDEX_FILE: "/tmp/index" } })).toEqual(
			Buffer.from("data\n"),
		);
		expect(executor.run.mock.calls[0][2].GIT_INDEX_FILE).toBe("/tmp/index");
		expect(executor.run.mock.calls[0][2].GIT_ALLOW_PROTOCOL).toBe("");
		await expect(git.read(["ls-files"], signal, { maxBytes: 2 })).rejects.toThrow();
		expect(await git.read(["ls-files"], signal, { maxBytes: 5 })).toBe("data");
	});

	it("throws when a query fails", async () => {
		const git = createGitRunner(fakeExecutor(128), "/repo", vi.fn());
		await expect(git.read(["status"], new AbortController().signal)).rejects.toThrow("Git unavailable");
	});

	it("asks the policy before a change and runs it without prompts", async () => {
		const executor = fakeExecutor(1);
		const order: string[] = [];
		const check = vi.fn(async (command: string) => {
			order.push(`check ${command}`);
			return undefined;
		});
		executor.run.mockImplementation(async (argv) => {
			// The probe of core.sshCommand is not the change; it runs first and exits 1 (unset).
			if (argv.includes("config")) return 1;
			order.push("run");
			return 1;
		});
		const git = createGitRunner(executor, "/repo", check);
		const signal = new AbortController().signal;
		expect(await git.change("git merge --ff-only x", ["merge", "--ff-only", "x"], signal)).toBe(1);
		expect(order).toEqual(["check git merge --ff-only x", "run"]);
		expect(check).toHaveBeenCalledWith("git merge --ff-only x", signal);
		const [argv, , env] = executor.run.mock.calls.at(-1) ?? [];
		expect(argv?.slice(-3)).toEqual(["merge", "--ff-only", "x"]);
		expect(argv).toContain("core.hooksPath=/dev/null");
		expect(env?.GIT_SSH_COMMAND).toBe("ssh -o BatchMode=yes");
		expect(env?.GIT_TERMINAL_PROMPT).toBe("0");
	});

	it("does not run a change the policy refuses and throws its reason", async () => {
		const executor = fakeExecutor();
		const git = createGitRunner(executor, "/repo", async () => "Read-only mode blocks this tool.");
		const failure = git.change("git fetch", ["fetch"], new AbortController().signal);
		await expect(failure).rejects.toThrow(GitBlockedError);
		await expect(failure).rejects.toThrow("Read-only mode blocks this tool.");
		expect(executor.run).not.toHaveBeenCalled();
	});

	it("passes the caller's signal to a fetch but never times out or cuts a merge", async () => {
		const executor = fakeExecutor();
		const git = createGitRunner(executor, "/repo", async () => undefined);
		const never = new AbortController().signal;
		await git.change("git merge", ["merge", "x"], never);
		expect(executor.run.mock.calls.at(-1)?.[4]).toBe(never);
		const session = new AbortController();
		await git.change("git fetch", ["fetch"], session.signal);
		const stop = executor.run.mock.calls.at(-1)?.[4];
		expect(stop?.aborted).toBe(false);
		session.abort();
		expect(stop?.aborted).toBe(true);
	});

	it("reviews a change on its signal and runs the process on the run signal", async () => {
		const executor = fakeExecutor();
		const git = createGitRunner(executor, "/repo", async () => undefined);
		const session = new AbortController().signal;
		const run = new AbortController().signal;
		await git.change("git merge", ["merge", "x"], session, run);
		expect(executor.run.mock.calls.at(-1)?.[4]).toBe(run);
	});

	it("runs nothing when the approval is pending and the session is aborted", async () => {
		const executor = fakeExecutor();
		const session = new AbortController();
		// Stands for an approval dialog: it stays open until the session is aborted.
		const check = vi.fn<GitPolicyCheck>(
			(_command, signal) =>
				new Promise((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
		);
		const git = createGitRunner(executor, "/repo", check);
		const change = git.change("git merge", ["merge", "x"], session.signal, new AbortController().signal);
		session.abort();
		await expect(change).rejects.toThrow();
		expect(check).toHaveBeenCalledWith("git merge", session.signal);
		expect(executor.run).not.toHaveBeenCalled();
	});
});

describe("change environment", () => {
	const signal = new AbortController().signal;
	// Answers the `git config --get` probe with `code`; every other run succeeds.
	function probeExecutor(code: number, stdout = "") {
		return {
			run: vi.fn<Run>(async (argv, _cwd, _env, output) => {
				if (!argv.includes("config")) return 0;
				output(Buffer.from(stdout), "stdout");
				return code;
			}),
		};
	}

	it("forwards where the user's Git configuration lives", async () => {
		vi.stubEnv("XDG_CONFIG_HOME", "/home/u/.config");
		vi.stubEnv("GIT_CONFIG_GLOBAL", "/home/u/gitconfig");
		const executor = probeExecutor(1);
		await createGitRunner(executor, "/repo", async () => undefined).change("git merge", ["merge", "x"], signal);
		const env = executor.run.mock.calls.at(-1)?.[2];
		expect(env?.XDG_CONFIG_HOME).toBe("/home/u/.config");
		expect(env?.GIT_CONFIG_GLOBAL).toBe("/home/u/gitconfig");
	});

	it("passes GIT_SSH_COMMAND through unchanged and does not read the repository", async () => {
		vi.stubEnv("GIT_SSH_COMMAND", "ssh -i /keys/work");
		const executor = probeExecutor(0, "ssh -i /keys/other\n");
		await createGitRunner(executor, "/repo", async () => undefined).change("git merge", ["merge", "x"], signal);
		expect(executor.run.mock.calls.at(-1)?.[2].GIT_SSH_COMMAND).toBe("ssh -i /keys/work");
		expect(executor.run).toHaveBeenCalledTimes(1);
	});

	it("keeps the repository's core.sshCommand instead of the batch default", async () => {
		vi.stubEnv("GIT_SSH_COMMAND", undefined);
		const executor = probeExecutor(0, "ssh -i /keys/work\n");
		await createGitRunner(executor, "/repo", async () => undefined).change("git merge", ["merge", "x"], signal);
		expect(executor.run.mock.calls[0][0]).toEqual(expect.arrayContaining(["config", "--get", "core.sshCommand"]));
		expect(executor.run.mock.calls.at(-1)?.[2].GIT_SSH_COMMAND).toBeUndefined();
	});

	it("sets the batch default when no core.sshCommand is configured", async () => {
		vi.stubEnv("GIT_SSH_COMMAND", undefined);
		const executor = probeExecutor(1);
		await createGitRunner(executor, "/repo", async () => undefined).change("git merge", ["merge", "x"], signal);
		expect(executor.run.mock.calls.at(-1)?.[2].GIT_SSH_COMMAND).toBe("ssh -o BatchMode=yes");
	});
});

describe("gitCommand", () => {
	it("quotes arguments the shell would split or expand", () => {
		expect(gitCommand(["fetch", "--", "origin", "refs/heads/main"])).toBe("git fetch -- origin refs/heads/main");
		expect(gitCommand(["merge", "a b", "it's", "$(x)"])).toBe("git merge 'a b' 'it'\\''s' '$(x)'");
	});
});

describe("isProtectedPath", () => {
	it.each([
		".git/config",
		"a/node_modules/x",
		".env",
		".ENV",
		".envrc",
		"app/.env.local",
		"x/.Env.production",
		"prod.env",
		"config/secrets.ENV",
		"app.env.local",
		"config.env.json",
	])("protects %s", (path) => expect(isProtectedPath(path)).toBe(true));

	it.each([
		".env.example",
		".env.sample",
		".env.template",
		"app.env.sample",
		"foo.envelope.ts",
		"src/environment.ts",
		"src/config.env.ts",
		"scripts/load.env.js",
		".gitignore",
		"env",
	])("allows %s", (path) => expect(isProtectedPath(path)).toBe(false));
});
