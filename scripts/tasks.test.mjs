import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { plan, TASKS } from "./tasks.mjs";
import { pins } from "./toolchain.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts", "tasks.mjs");
const run = (args, env = process.env) => spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });

test("each task has the npm script of the same name, and no script names another task", () => {
	const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	const calls = Object.entries(scripts).filter(([, command]) => command.includes("scripts/tasks.mjs"));
	assert.deepEqual(
		Object.fromEntries(calls),
		Object.fromEntries(Object.keys(TASKS).map((name) => [name, `node scripts/tasks.mjs ${name}`])),
	);
});

test("a prerequisite runs before the tasks that need it, and only once", () => {
	assert.deepEqual(plan(["test:go", "build:offline", "test:race"]), [
		"toolchain",
		"test:go",
		"hooks",
		"build:native",
		"build:offline",
		"test:race",
	]);
	// Every prerequisite exists.
	assert.equal(new Set(plan(Object.keys(TASKS))).size, Object.keys(TASKS).length);
});

test("everything that compiles or tests Go and Rust checks the toolchain first", () => {
	for (const name of ["build", "build:web", "check:go", "test:rust", "test:contract", "test:integration", "coverage"]) {
		assert.equal(plan([name])[0], "toolchain", name);
	}
});

test("an unknown or missing task lists the known ones and runs nothing", () => {
	for (const args of [["toolchain", "nope"], ["toString"], []]) {
		const result = run(args);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /build:native/);
		assert.equal(result.stdout, "");
	}
});

test("go gets the pinned versions and the arguments of docs-guard, and its failure stops the run", { skip: process.platform === "win32" }, (t) => {
	const bin = mkdtempSync(join(tmpdir(), "ciel-tasks-"));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	const go = (code) => {
		writeFileSync(join(bin, "go"), `#!/bin/sh\necho "$GOTOOLCHAIN $RUSTUP_TOOLCHAIN $*"\nexit ${code}\n`);
		chmodSync(join(bin, "go"), 0o755);
	};
	const env = { ...process.env, PATH: [bin, process.env.PATH].join(delimiter), GOTOOLCHAIN: "local" };
	const pinned = pins(root);

	go(0);
	const passed = run(["docs-guard", "range", "a..b"], env);
	assert.equal(passed.status, 0, passed.stderr);
	assert.equal(passed.stdout.split("\n")[1], `go${pinned.go} ${pinned.rust} -C go run ./cmd/ciel-docguard range a..b`);

	go(3);
	const failed = run(["docs-guard", "pre-commit"], env);
	assert.equal(failed.status, 1);
	assert.match(failed.stderr, /^\[tasks\] go -C go run .* pre-commit: exit 3$/m);
});
