import { execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { GitCheckpoints } from "../src/core/git-checkpoint.ts";
import { createTestUiContext } from "./suite/harness.ts";

let cwd: string;
let checkpoints: GitCheckpoints;
const path = (name: string) => join(cwd, name);
const write = (name: string, text: string) => writeFileSync(path(name), text);
const read = (name: string) => readFileSync(path(name), "utf8");
function git(...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "" },
	});
}

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "ciel-checkpoint-test-"));
	vi.stubEnv("HOME", cwd);
	vi.stubEnv(ENV_AGENT_DIR, path("profile"));
	git("init", "-q");
	write("tracked", "original");
	git("update-index", "--add", "--", "tracked");
	checkpoints = new GitCheckpoints();
});

afterEach(() => {
	rmSync(cwd, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

describe("GitCheckpoints", () => {
	it("keeps the first clean worktree per entry and session without touching the index", async () => {
		const index = readFileSync(path(".git/index"));
		await checkpoints.capture(cwd, "a");
		write("tracked", "a longer edit");
		write("untracked", "private");
		await checkpoints.capture(cwd, "a");
		await checkpoints.capture(cwd, "b");
		expect(read("tracked")).toBe("a longer edit");
		const confirm = vi.fn(async () => false);
		const ui = createTestUiContext({ confirm });
		await new GitCheckpoints().offer(cwd, "a", ui);
		await checkpoints.offer(cwd, "b", ui);
		expect(confirm).not.toHaveBeenCalled();
		await checkpoints.offer(cwd, "a", ui);
		expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Sobrescrever "tracked"'));
		expect(read("tracked")).toBe("a longer edit");
		confirm.mockResolvedValue(true);
		await checkpoints.offer(cwd, "a", ui);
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
		await checkpoints.capture(cwd, "a");
		unlinkSync(path("tracked"));
		write("other", "somebody else's work");
		write("missing file", "recreated");
		await checkpoints.offer(
			cwd,
			"a",
			createTestUiContext({ confirm: async (_, message) => !message.includes('"other"') }),
		);
		expect(read("tracked")).toBe("prior\0bytes");
		expect(read("other")).toBe("somebody else's work");
		expect(existsSync(path("missing file"))).toBe(false);
	});

	it.each(["index", "content", "branch"])("stops when %s changes during approval", async (change) => {
		await checkpoints.capture(cwd, "a");
		write("tracked", "after");
		const notify = vi.fn();
		const confirm = vi.fn(async () => {
			if (change === "index") git("update-index", "--force-remove", "--", "tracked");
			if (change === "content") write("tracked", "concurrent");
			if (change === "branch") git("symbolic-ref", "HEAD", "refs/heads/another");
			return true;
		});
		await checkpoints.offer(cwd, "a", createTestUiContext({ confirm, notify }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledWith(expect.any(String), "warning");
		expect(read("tracked")).toBe(change === "content" ? "concurrent" : "after");
	});

	it("excludes protected paths and both profiles even with approval", async () => {
		vi.stubEnv("CIEL_PROTECTED_PATHS", "1");
		const names = ["app.env.local", "node_modules/x", "profile/x", ".ciel/agent/x"];
		for (const dir of ["node_modules", "profile", ".ciel/agent"]) mkdirSync(path(dir), { recursive: true });
		for (const name of names) write(name, "before");
		git("update-index", "--add", "--", ...names);
		await checkpoints.capture(cwd, "a");
		for (const name of [...names, "tracked"]) write(name, "after");
		const confirm = vi.fn(async () => true);
		await checkpoints.offer(cwd, "a", createTestUiContext({ confirm }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(read("tracked")).toBe("original");
		for (const name of names) expect(read(name)).toBe("after");
	});

	it.each([symlinkSync, linkSync])("rejects a replacement link (%s)", async (link) => {
		await checkpoints.capture(cwd, "a");
		write("private", "private");
		unlinkSync(path("tracked"));
		link(path("private"), path("tracked"));
		const confirm = vi.fn(async () => true);
		await checkpoints.offer(cwd, "a", createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
		expect(read("private")).toBe("private");
	});

	it("does not follow a directory replaced during confirmation", async () => {
		mkdirSync(path("dir"));
		mkdirSync(path("profile"));
		write("dir/file", "before");
		git("update-index", "--add", "--", "dir/file");
		await checkpoints.capture(cwd, "a");
		write("dir/file", "after");
		write("profile/file", "after");
		const confirm = vi.fn(async () => {
			rmSync(path("dir"), { recursive: true });
			symlinkSync(path("profile"), path("dir"));
			return true;
		});
		await checkpoints.offer(cwd, "a", createTestUiContext({ confirm }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(read("profile/file")).toBe("after");
	});

	it("does not invoke configured external filters", async () => {
		git("config", "filter.example.clean", "touch filter-ran");
		write(".gitattributes", "tracked filter=example\n");
		write("tracked", "dirty");
		await checkpoints.capture(cwd, "a");
		expect(existsSync(path("filter-ran"))).toBe(false);
	});

	it("rejects a changed index before offering restoration", async () => {
		await checkpoints.capture(cwd, "a");
		write("tracked", "staged change");
		git("update-index", "--", "tracked");
		write("tracked", "unstaged change");
		const confirm = vi.fn(async () => true);
		await checkpoints.offer(cwd, "a", createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
		expect(read("tracked")).toBe("unstaged change");
		expect(git("show", ":tracked").toString()).toBe("staged change");
	});

	it("silently skips cancellation and non-repositories", async () => {
		await checkpoints.capture(cwd, "a", AbortSignal.abort());
		const outside = mkdtempSync(join(tmpdir(), "ciel-no-git-"));
		try {
			await checkpoints.capture(outside, "b");
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
		write("tracked", "after");
		const confirm = vi.fn(async () => true);
		for (const id of ["a", "b"]) await checkpoints.offer(cwd, id, createTestUiContext({ confirm }));
		expect(confirm).not.toHaveBeenCalled();
	});
});
