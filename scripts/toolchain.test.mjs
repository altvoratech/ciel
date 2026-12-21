import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mismatches, pins, staleModules } from "./toolchain.mjs";

const script = fileURLToPath(new URL("./toolchain.mjs", import.meta.url));
const want = { go: "1.27.5", rust: "1.100.1", node: "24.24.0", npm: "11.21.3" };

/** A project pinned to `versions`, with installed modules that match its lockfile. */
function project(t, versions = want, files = {}) {
	const root = mkdtempSync(join(tmpdir(), "ciel-toolchain-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const packages = { "node_modules/x": { version: "1.1.0" } };
	const all = {
		"go.mod": `module example\n\ngo ${versions.go}\n`,
		"packages/env/daemon/rust-toolchain.toml": `[toolchain]\nchannel = "${versions.rust}"\n`,
		"package.json": JSON.stringify({
			devEngines: {
				runtime: { name: "node", version: versions.node },
				packageManager: { name: "npm", version: versions.npm },
			},
		}),
		"package-lock.json": JSON.stringify({ packages }),
		"node_modules/.package-lock.json": JSON.stringify({ packages }),
		...files,
	};
	for (const [name, text] of Object.entries(all)) {
		if (text === undefined) continue;
		mkdirSync(dirname(join(root, name)), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	return root;
}

/** Runs the command with only the given tools on PATH; each value is what the tool prints. */
function run(root, tools) {
	const bin = join(root, "bin");
	mkdirSync(bin);
	for (const [name, output] of Object.entries(tools)) {
		writeFileSync(join(bin, name), `#!/bin/sh\necho '${output}'\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const env = { ...process.env, PATH: [bin, "/usr/bin/nowhere"].join(delimiter) };
	return spawnSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" });
}

const node = process.versions.node;
const tools = { go: "go1.27.5", rustc: "rustc 1.100.1 (20ddd0171 2026-11-25)", npm: "11.21.3" };

test("only the exact version matches: older, newer, prerelease and missing are refused", () => {
	assert.deepEqual(mismatches(want, want), []);
	for (const go of ["1.27.4", "1.28.0", "1.27.5-rc1", undefined]) {
		assert.deepEqual(
			mismatches(want, { ...want, go }).map((entry) => entry.tool),
			["go"],
		);
	}
	assert.equal(mismatches(want, { ...want, rust: "1.100.1-nightly" }).length, 1);
	assert.match(mismatches(want, { ...want, node: "24.22.0" })[0].fix, /nvm install 24\.24\.0/);
});

test("installed modules must match the lockfile, except links and optional packages", () => {
	const lock = {
		"": {},
		"packages/a": {},
		"node_modules/a": { link: true },
		"node_modules/x": { version: "1.1.0" },
		"node_modules/win": { version: "1.0.0", optional: true },
	};
	assert.deepEqual(staleModules(lock, { "node_modules/x": { version: "1.1.0" } }), []);
	assert.deepEqual(staleModules(lock, { "node_modules/x": { version: "1.0.0" } }), [
		"node_modules/x: 1.0.0, esperado 1.1.0",
	]);
	assert.equal(staleModules(lock, {}).length, 1);
});

test("pins come from the files each tool reads, and mise.toml must agree with them", (t) => {
	assert.deepEqual(pins(project(t)), want);
	const mise = (go) => `[tools]\nnode = "24.24.0"\ngo = "${go}"\nrust = "1.100.1"\n`;
	assert.deepEqual(pins(project(t, want, { "mise.toml": mise("1.27.5") })), want);
	assert.throws(() => pins(project(t, want, { "mise.toml": mise("1.27.4") })), /mise\.toml.*1\.27\.4.*go\.mod.*1\.27\.5/);
});

test("bun is checked only when mise.toml declares it, and then needs bun.lock", (t) => {
	const mise = { "mise.toml": '[tools]\nbun = "1.5.0"\n' };
	assert.throws(() => pins(project(t, want, mise)), /bun\.lock/);
	assert.equal(pins(project(t, want, { ...mise, "bun.lock": "{}" })).bun, "1.5.0");
});

test("the command is silent when everything matches", (t) => {
	const result = run(project(t, { ...want, node }), tools);
	assert.equal(result.stderr + result.stdout, "");
	assert.equal(result.status, 0);
});

test("the command names each wrong or missing tool, without a stack trace", (t) => {
	const { rustc, ...rest } = tools;
	const result = run(project(t, { ...want, node }), { ...rest, go: "go1.28.0" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /go: 1\.28\.0, esperado 1\.27\.5/);
	assert.match(result.stderr, /rust: não encontrado, esperado 1\.100\.1.*rustup toolchain install 1\.100\.1/);
	assert.doesNotMatch(result.stderr, /\n\s+at /);
});

test("stale or absent modules point at npm ci", (t) => {
	const installed = { packages: { "node_modules/x": { version: "1.0.0" } } };
	for (const text of [JSON.stringify(installed), undefined]) {
		const result = run(project(t, { ...want, node }, { "node_modules/.package-lock.json": text }), tools);
		assert.equal(result.status, 1);
		assert.equal(result.stderr.match(/npm ci --ignore-scripts/g).length, 1, result.stderr);
	}
});
