import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const hooks = [".husky/pre-commit", ".husky/commit-msg", ".husky/pre-push"];

/** A repository with the real hooks and one commit. Shell lines replace `npm` (`check`), `go` (`guard`) and `make`. */
function repository(t, check, { guard = "exit 0", make = "exit 0" } = {}) {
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
	for (const path of [...hooks, "scripts/pre-commit.mjs", "scripts/check-lockfile-commit.mjs"])
		cpSync(join(root, path), join(cwd, path));
	writeFileSync(join(cwd, "file.ts"), "one\n\n\n\n\n\n\n\ntwo\n");
	git("add", "--", ".");
	git("commit", "--quiet", "-m", "base");
	mkdirSync(bin);
	for (const [name, lines] of Object.entries({ npm: check, go: guard, make })) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${lines}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	git("config", "core.hooksPath", ".husky");
	return {
		git,
		write: (path, text) => writeFileSync(join(cwd, path), text),
		read: (path) => readFileSync(join(cwd, path), "utf8"),
		commit: () => spawnSync("git", ["commit", "--quiet", "-m", "change"], { cwd, env, encoding: "utf8" }),
		push: (...args) => spawnSync("git", ["push", "--quiet", "remote", ...args], { cwd, env, encoding: "utf8" }),
	};
}

test("the hooks are valid shell that Git can run", () => {
	for (const hook of hooks) {
		const result = spawnSync("sh", ["-n", join(root, hook)], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(statSync(join(root, hook)).mode & 0o111, 0o111, hook);
	}
});

for (const command of ["pre-commit", "commit-msg"]) {
	test(`a finding of ${command} stops the commit`, (t) => {
		const repo = repository(t, "exit 0", { guard: `echo "$*" >> .git/guard\n[ "$5" != ${command} ]` });
		repo.write("file.ts", "changed\n");
		repo.git("add", "--", "file.ts");
		assert.equal(repo.commit().status, 1);
		assert.equal(repo.git("log", "--format=%s"), "base\n");
		assert.match(repo.read(".git/guard"), new RegExp(`-C go run ./cmd/ciel-docguard ${command}`));
	});
}

test("the guard receives the message file", (t) => {
	const repo = repository(t, "exit 0", { guard: '[ "$5" != commit-msg ] || cp "$6" .git/seen' });
	repo.write("file.ts", "changed\n");
	repo.git("add", "--", "file.ts");
	assert.equal(repo.commit().status, 0);
	assert.match(repo.read(".git/seen"), /^change$/m);
});

/** Records what a push runs: the refs that the guard reads, each command and the Git variables it inherits. */
function pushing(t, options) {
	const log = 'echo "$0 $* [$GIT_DIR]" | sed "s#.*/##" >> .git/log';
	const repo = repository(t, log, {
		guard: `cat > .git/pushed\n${options?.guard ?? "exit 0"}`,
		make: `${log}\n${options?.make ?? "exit 0"}`,
	});
	repo.git("init", "--quiet", "--bare", ".git/remote");
	repo.git("remote", "add", "remote", ".git/remote");
	repo.write(".git/log", "");
	return repo;
}

test("a push runs the guard, the checks and the tests", (t) => {
	const repo = pushing(t);
	const result = repo.push("HEAD:refs/heads/main");
	assert.equal(result.status, 0, result.stderr);
	assert.match(repo.read(".git/pushed"), /^HEAD [0-9a-f]{40} refs\/heads\/main 0{40}$/m);
	assert.equal(repo.read(".git/log"), "make toolchain-fresh check build-executor test-go []\nnpm run test:scripts []\n");
	// Deleting a branch sends no commit.
	repo.write(".git/log", "");
	assert.equal(repo.push("--delete", "main").status, 0);
	assert.equal(repo.read(".git/log"), "");
});

for (const failing of ["guard", "make"]) {
	test(`a failure of ${failing} stops the push`, (t) => {
		const repo = pushing(t, { [failing]: "exit 1" });
		assert.equal(repo.push("HEAD:refs/heads/main").status, 1);
		assert.equal(repo.git("ls-remote", "remote"), "");
	});
}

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
