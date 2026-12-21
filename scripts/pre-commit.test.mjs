import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** A repository with the real hook, one commit, and `npm` replaced by the shell lines of `check`. */
function repository(t, check) {
	const cwd = mkdtempSync(join(tmpdir(), "ciel-pre-commit-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const bin = join(cwd, ".git", "test-bin");
	const env = {
		PATH: [bin, process.env.PATH].join(delimiter),
		GIT_CONFIG_GLOBAL: devNull,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
	git("init", "--quiet");
	for (const path of [".husky/pre-commit", "scripts/pre-commit.mjs", "scripts/check-lockfile-commit.mjs"])
		cpSync(join(root, path), join(cwd, path));
	writeFileSync(join(cwd, "file.ts"), "one\n\n\n\n\n\n\n\ntwo\n");
	git("add", "--", ".");
	git("commit", "--quiet", "-m", "base");
	mkdirSync(bin);
	writeFileSync(join(bin, "npm"), `#!/bin/sh\n${check}\n`);
	chmodSync(join(bin, "npm"), 0o755);
	git("config", "core.hooksPath", ".husky");
	return {
		git,
		write: (path, text) => writeFileSync(join(cwd, path), text),
		read: (path) => readFileSync(join(cwd, path), "utf8"),
		commit: () => spawnSync("git", ["commit", "--quiet", "-m", "change"], { cwd, env, encoding: "utf8" }),
	};
}

test("the hook is valid shell", () => {
	const result = spawnSync("sh", ["-n", join(root, ".husky/pre-commit")], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
});

test("a failed check stops the commit", (t) => {
	const repo = repository(t, "exit 1");
	repo.write("file.ts", "changed\n");
	repo.git("add", "--", "file.ts");
	assert.equal(repo.commit().status, 1);
	assert.equal(repo.git("log", "--format=%s"), "base\n");
});

test("formatting of a fully staged file enters the commit", (t) => {
	const repo = repository(t, `printf 'formatted\\n' > 'a b ç.ts'`);
	repo.write("a b ç.ts", "raw\n");
	repo.git("add", "--", "a b ç.ts");
	const result = repo.commit();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(repo.git("show", "HEAD:a b ç.ts"), "formatted\n");
	assert.equal(repo.git("status", "--porcelain"), "");
});

test("unstaged hunks stay out of the commit", (t) => {
	const repo = repository(t, "exit 0");
	repo.write("file.ts", "ONE\n\n\n\n\n\n\n\ntwo\n");
	repo.git("add", "--", "file.ts");
	repo.write("file.ts", "ONE\n\n\n\n\n\n\n\nTWO\n");
	const result = repo.commit();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(repo.git("show", "HEAD:file.ts"), "ONE\n\n\n\n\n\n\n\ntwo\n");
	assert.equal(repo.read("file.ts"), "ONE\n\n\n\n\n\n\n\nTWO\n");
});

test("a partially staged file that the check rewrites stops the commit by name", (t) => {
	const repo = repository(t, `printf 'formatted\\n' > file.ts`);
	repo.write("file.ts", "ONE\n\n\n\n\n\n\n\ntwo\n");
	repo.git("add", "--", "file.ts");
	repo.write("file.ts", "ONE\n\n\n\n\n\n\n\nTWO\n");
	const result = repo.commit();
	assert.equal(result.status, 1);
	assert.match(result.stderr, /file\.ts/);
	assert.equal(repo.git("show", ":file.ts"), "ONE\n\n\n\n\n\n\n\ntwo\n");
});
