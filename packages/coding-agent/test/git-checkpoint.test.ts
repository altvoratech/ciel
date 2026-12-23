import { execFileSync, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import type { Executor } from "../src/core/execution/executor.ts";
import { type CheckpointFiles, GitCheckpoints } from "../src/core/git/git-checkpoint.ts";
import { createGitRunner, GitBlockedError } from "../src/core/git/git-runner.ts";
import { createTestUiContext } from "./suite/harness.ts";

let cwd: string;
let checkpoints: GitCheckpoints;
let runner: ReturnType<typeof createGitRunner>;
let files: { [K in keyof CheckpointFiles]: ReturnType<typeof vi.fn<CheckpointFiles[K]>> };
const live = new AbortController().signal;
const path = (name: string) => join(cwd, name);
const write = (name: string, text: string) => writeFileSync(path(name), text);
const read = (name: string) => readFileSync(path(name), "utf8");
function git(...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "" },
	});
}

// Runs Git as the executor would, without the Rust daemon.
const processes: Pick<Executor, "run"> = {
	run: (argv, dir, env, output, signal) =>
		new Promise((resolve, reject) => {
			const child = spawn(argv[0], argv.slice(1), { cwd: dir, env, signal, stdio: ["ignore", "pipe", "pipe"] });
			child.stdout.on("data", (data: Buffer) => output(data, "stdout"));
			child.stderr.on("data", (data: Buffer) => output(data, "stderr"));
			child.on("error", reject);
			child.on("close", (code) => resolve(code ?? -1));
		}),
};

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "ciel-checkpoint-test-"));
	vi.stubEnv("HOME", cwd);
	vi.stubEnv(ENV_AGENT_DIR, path("profile"));
	git("init", "-q");
	write("tracked", "original");
	git("update-index", "--add", "--", "tracked");
	checkpoints = new GitCheckpoints();
	runner = createGitRunner(processes, cwd, async () => undefined);
	// Like the session's, these create parents and set the mode. Policy refusals are simulated per test.
	files = {
		write: vi.fn(async (target, content, mode) => {
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, content);
			chmodSync(target, mode);
		}),
		remove: vi.fn(async (target) => unlinkSync(target)),
	};
});

const capture = (id: string, ui = createTestUiContext({}), signal = live) =>
	checkpoints.capture(cwd, id, ui, runner, signal);
const offer = (id: string, ui = createTestUiContext({}), signal = live, target = checkpoints) =>
	target.offer(cwd, id, ui, runner, files, signal);

afterEach(() => {
	rmSync(cwd, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

describe("GitCheckpoints", () => {
	it("keeps the first clean worktree per entry and session without touching the index", async () => {
		const index = readFileSync(path(".git/index"));
		await capture("a");
		write("tracked", "a longer edit");
		write("untracked", "private");
		await capture("a");
		await capture("b");
		expect(read("tracked")).toBe("a longer edit");
		const confirm = vi.fn(async () => false);
		const ui = createTestUiContext({ confirm });
		await offer("a", ui, live, new GitCheckpoints());
		await offer("b", ui);
		expect(confirm).not.toHaveBeenCalled();
		await offer("a", ui);
		expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Sobrescrever "tracked"'), {
			signal: live,
		});
		expect(read("tracked")).toBe("a longer edit");
		confirm.mockResolvedValue(true);
		await offer("a", ui);
		expect(read("tracked")).toBe("original");
		expect(read("untracked")).toBe("private");
		expect(readFileSync(path(".git/index"))).toEqual(index);
	});

	it("restores unstaged bytes and deletions only for individually approved paths", async () => {
		write("other", "before");
		write("missing file", "before");
		git("update-index", "--add", "--", "other", "missing file");
		write("tracked", "prior\0bytes");
		unlinkSync(path("missing file"));
		await capture("a");
		unlinkSync(path("tracked"));
		write("other", "somebody else's work");
		write("missing file", "recreated");
		await offer("a", createTestUiContext({ confirm: async (_, message) => !message.includes('"other"') }));
		expect(read("tracked")).toBe("prior\0bytes");
		expect(read("other")).toBe("somebody else's work");
		expect(existsSync(path("missing file"))).toBe(false);
	});

	it.each(["index", "content", "branch"])("stops when %s changes during approval", async (change) => {
		await capture("a");
		write("tracked", "after");
		const notify = vi.fn();
		const confirm = vi.fn(async () => {
			if (change === "index") git("update-index", "--force-remove", "--", "tracked");
			if (change === "content") write("tracked", "concurrent");
			if (change === "branch") git("symbolic-ref", "HEAD", "refs/heads/another");
			return true;
		});
		await offer("a", createTestUiContext({ confirm, notify }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledWith(expect.any(String), "warning");
		expect(read("tracked")).toBe(change === "content" ? "concurrent" : "after");
	});

	it("restores templates and names that merely contain env, but not environment files", async () => {
		const names = [".env.example", "foo.envelope.ts", ".ENV", ".envrc", ".env.local"];
		for (const name of names) write(name, "before");
		git("update-index", "--add", "--", ...names);
		await capture("a");
		for (const name of names) write(name, "after");
		const confirm = vi.fn(async () => true);
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).toHaveBeenCalledTimes(2);
		for (const name of [".env.example", "foo.envelope.ts"]) expect(read(name)).toBe("before");
		for (const name of [".ENV", ".envrc", ".env.local"]) expect(read(name)).toBe("after");
	});

	it("excludes protected paths and both profiles even with approval", async () => {
		vi.stubEnv("CIEL_PROTECTED_PATHS", "1");
		const names = [".env.local", "node_modules/x", "profile/x", ".ciel/agent/x"];
		for (const dir of ["node_modules", "profile", ".ciel/agent"]) mkdirSync(path(dir), { recursive: true });
		for (const name of names) write(name, "before");
		git("update-index", "--add", "--", ...names);
		await capture("a");
		for (const name of [...names, "tracked"]) write(name, "after");
		const confirm = vi.fn(async () => true);
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(read("tracked")).toBe("original");
		for (const name of names) expect(read(name)).toBe("after");
	});

	it.each([symlinkSync, linkSync])("rejects a replacement link (%s)", async (link) => {
		await capture("a");
		write("private", "private");
		unlinkSync(path("tracked"));
		link(path("private"), path("tracked"));
		const confirm = vi.fn(async () => true);
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
		expect(read("private")).toBe("private");
	});

	it("does not follow a directory replaced during confirmation", async () => {
		mkdirSync(path("dir"));
		mkdirSync(path("profile"));
		write("dir/file", "before");
		git("update-index", "--add", "--", "dir/file");
		await capture("a");
		write("dir/file", "after");
		write("profile/file", "after");
		const confirm = vi.fn(async () => {
			rmSync(path("dir"), { recursive: true });
			symlinkSync(path("profile"), path("dir"));
			return true;
		});
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(read("profile/file")).toBe("after");
	});

	it("does not invoke configured external filters", async () => {
		git("config", "filter.example.clean", "touch filter-ran");
		write(".gitattributes", "tracked filter=example\n");
		write("tracked", "dirty");
		await capture("a");
		expect(existsSync(path("filter-ran"))).toBe(false);
	});

	it("rejects a changed index before offering restoration", async () => {
		await capture("a");
		write("tracked", "staged change");
		git("update-index", "--", "tracked");
		write("tracked", "unstaged change");
		const confirm = vi.fn(async () => true);
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
		expect(read("tracked")).toBe("unstaged change");
		expect(git("show", ":tracked").toString()).toBe("staged change");
	});

	it("silently skips cancellation and non-repositories", async () => {
		const notify = vi.fn();
		await capture("a", createTestUiContext({ notify }), AbortSignal.abort());
		const outside = mkdtempSync(join(tmpdir(), "ciel-no-git-"));
		try {
			await checkpoints.capture(outside, "b", createTestUiContext({ notify }), runner, live);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
		write("tracked", "after");
		const confirm = vi.fn(async () => true);
		for (const id of ["a", "b"]) await offer(id, createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
	});

	it("recreates the directory of a restored file that was removed", async () => {
		mkdirSync(path("dir/inner"), { recursive: true });
		write("dir/inner/file", "before");
		git("update-index", "--add", "--", "dir/inner/file");
		await capture("a");
		rmSync(path("dir"), { recursive: true });
		const notify = vi.fn();
		await offer("a", createTestUiContext({ confirm: async () => true, notify }));
		expect(read("dir/inner/file")).toBe("before");
		expect(notify).toHaveBeenCalledWith("Arquivos restaurados: 1.", "info");
	});

	it("keeps the permissions of an existing file and restores the executable bit", async () => {
		await capture("a");
		write("tracked", "after");
		chmodSync(path("tracked"), 0o600);
		await offer("a", createTestUiContext({ confirm: async () => true }));
		expect(files.write).toHaveBeenCalledWith(path("tracked"), Buffer.from("original"), 0o600);
		expect(statSync(path("tracked")).mode & 0o777).toBe(0o600);
	});

	it("warns when the files cannot be captured", async () => {
		write("tracked", "x");
		truncateSync(path("tracked"), 16 * 1024 * 1024 + 1);
		const notify = vi.fn();
		await capture("a", createTestUiContext({ notify }));
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("não puderam ser guardados"), "warning");
		const confirm = vi.fn(async () => true);
		await offer("a", createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
	});

	it("warns once per distinct capture failure and again after a successful capture", async () => {
		write("tracked", "x");
		truncateSync(path("tracked"), 16 * 1024 * 1024 + 1);
		const notify = vi.fn();
		const ui = createTestUiContext({ notify });
		await capture("a", ui);
		await capture("b", ui);
		expect(notify).toHaveBeenCalledOnce();
		write("tracked", "fine");
		await capture("c", ui);
		truncateSync(path("tracked"), 16 * 1024 * 1024 + 1);
		await capture("d", ui);
		expect(notify).toHaveBeenCalledTimes(2);
	});

	it("ends the offer without more dialogs when it is aborted during a dialog", async () => {
		write("other", "before");
		git("update-index", "--add", "--", "other");
		await capture("a");
		write("tracked", "after");
		write("other", "after");
		const controller = new AbortController();
		const confirm = vi.fn(async () => {
			controller.abort();
			return true;
		});
		const notify = vi.fn();
		await offer("a", createTestUiContext({ confirm, notify }), controller.signal);
		expect(confirm).toHaveBeenCalledOnce();
		expect(confirm.mock.calls[0]).toEqual([expect.any(String), expect.any(String), { signal: controller.signal }]);
		expect(files.write).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
		expect(read("tracked")).toBe("after");
	});

	it("reports how many files were restored when it is aborted during the restore", async () => {
		write("other", "before");
		write("second", "before");
		git("update-index", "--add", "--", "other", "second");
		await capture("a");
		write("tracked", "after");
		write("other", "after");
		write("second", "after");
		const controller = new AbortController();
		files.write.mockImplementation(async (target, content, mode) => {
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, content);
			chmodSync(target, mode);
			controller.abort();
		});
		const notify = vi.fn();
		await offer("a", createTestUiContext({ confirm: async () => true, notify }), controller.signal);
		expect(files.write).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledWith("Restauração interrompida após 1 arquivo(s).", "warning");
	});

	it("checkpoints the whole repository when the session runs in a subdirectory", async () => {
		mkdirSync(path("sub"));
		const nested = createGitRunner(processes, path("sub"), async () => undefined);
		await checkpoints.capture(path("sub"), "a", createTestUiContext({}), nested, live);
		write("tracked", "after");
		const confirm = vi.fn(async () => true);
		await checkpoints.offer(path("sub"), "a", createTestUiContext({ confirm }), nested, files, live);
		expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Sobrescrever "tracked"'), {
			signal: live,
		});
		expect(read("tracked")).toBe("original");
	});

	it("skips and reports a path the policy refuses, and still restores the others", async () => {
		write("other", "before");
		git("update-index", "--add", "--", "other");
		await capture("a");
		write("tracked", "after");
		write("other", "after");
		files.write.mockImplementation(async (target, content) => {
			if (target === path("other")) throw new GitBlockedError("Blocked by Ciel policy: read-only.");
			writeFileSync(target, content);
		});
		const notify = vi.fn();
		await offer("a", createTestUiContext({ confirm: async () => true, notify }));
		expect(read("other")).toBe("after");
		expect(read("tracked")).toBe("original");
		expect(notify).toHaveBeenCalledWith(
			'Arquivo não restaurado: "other". Blocked by Ciel policy: read-only.',
			"warning",
		);
		expect(notify).toHaveBeenCalledWith("Arquivos restaurados: 1.", "info");
	});

	it("removes a file that did not exist at the checkpoint through the reviewed callback", async () => {
		unlinkSync(path("tracked"));
		await capture("a");
		write("tracked", "recreated");
		await offer("a", createTestUiContext({ confirm: async () => true }));
		expect(files.remove).toHaveBeenCalledWith(path("tracked"));
		expect(existsSync(path("tracked"))).toBe(false);
	});
});
