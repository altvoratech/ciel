import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mismatches, outdated, pins, review, reviewProblem, staleModules } from "./toolchain.mjs";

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
	const left = { "node_modules/x": { version: "1.1.0" }, "node_modules/old": { version: "9.0.0" } };
	assert.deepEqual(staleModules(lock, left), ["node_modules/old: 9.0.0, fora do lockfile"]);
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
	assert.match(result.stderr, /rust: não encontrado nem baixado, esperado 1\.100\.1.*rustup toolchain install 1\.100\.1/);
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

test("the review of the pins expires after 30 days, and a bad or future date counts as expired", () => {
	assert.equal(reviewProblem("2026-12-21", "2026-12-21"), undefined);
	assert.equal(reviewProblem("2026-12-21", "2027-01-20"), undefined);
	assert.match(reviewProblem("2026-12-21", "2027-01-21"), /make toolchain-review/);
	for (const reviewed of ["2027-02-01", "ontem", undefined, "2026-12-1", "Dec 20 2026", "2026-12-20T10:00:00", "2026-11-31"]) {
		assert.match(reviewProblem(reviewed, "2026-12-21"), /make toolchain-review/);
	}
});

test("the push warns, without blocking, in the last week of the review", (t) => {
	const day = (ago) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
	const fresh = (ago) => {
		const root = project(t, want, { "scripts/toolchain-review.json": JSON.stringify({ reviewed: day(ago) }) });
		return spawnSync(process.execPath, [script, "--fresh"], { cwd: root, encoding: "utf8" });
	};
	assert.deepEqual([fresh(20).status, fresh(20).stderr], [0, ""]);
	assert.equal(fresh(25).status, 0);
	assert.match(fresh(25).stderr, /aviso.*make toolchain-review/);
	assert.equal(fresh(32).status, 1);
});

test("a Go that cannot be found or downloaded is explained", (t) => {
	const { go, ...rest } = tools;
	const result = run(project(t, { ...want, node }), rest);
	assert.match(result.stderr, /go: não encontrado nem baixado, esperado 1\.27\.5/);
});

/** The upstream release lists, with the given newest versions. */
const upstream = ({ go = ["go1.27.5", "go1.26.12"], node = {}, rust = "1.100.1" } = {}) => {
	const release = { version: "v24.24.0", lts: "Krypton", npm: "11.21.3", ...node };
	const pages = {
		"go.dev": JSON.stringify(go.map((version) => ({ version }))),
		"nodejs.org": JSON.stringify([{ version: "v26.15.1", lts: "Lithium", npm: "11.21.3" }, release]),
		"static.rust-lang.org": `[pkg.cargo]\nversion = "0.1.0"\n[pkg.rustc]\nversion = "${rust} (abc 2026-11-25)"\n`,
	};
	return async (url) => pages[new URL(url).host];
};

test("a pin is outdated when its own line has a newer release or left support", async () => {
	const late = async (lists) => (await outdated(want, upstream(lists))).map(({ tool, latest }) => [tool, latest]);
	assert.deepEqual(await late(), []);
	assert.deepEqual(await late({ go: ["go1.28.0", "go1.27.5"] }), []);
	assert.deepEqual(await late({ go: ["go1.28.0", "go1.27.6"] }), [["go", "1.27.6"]]);
	assert.deepEqual(await late({ go: ["go1.29.0", "go1.28.3"] }), [["go", "1.29.0"]]);
	assert.deepEqual(await late({ node: { version: "v24.25.0" } }), [["node", "24.25.0"]]);
	assert.deepEqual(await late({ node: { lts: false } }), [["node", "26.15.1"]]);
	assert.deepEqual(await late({ node: { npm: "11.22.0" } }), [["npm", "11.22.0"]]);
	assert.deepEqual(await late({ rust: "1.101.0" }), [["rust", "1.101.0"]]);
});

test("the review writes today's date only when every pin is current", async (t) => {
	const stamp = "scripts/toolchain-review.json";
	const root = project(t, want, { [stamp]: '{ "reviewed": "2026-11-01" }\n' });
	const before = readFileSync(join(root, stamp), "utf8");
	assert.equal((await review(root, "2026-12-21", upstream({ rust: "1.101.0" }))).length, 1);
	const offline = async () => {
		throw new TypeError("fetch failed");
	};
	assert.match((await review(root, "2026-12-21", offline))[0], /fetch failed/);
	assert.equal(readFileSync(join(root, stamp), "utf8"), before);
	assert.deepEqual(await review(root, "2026-12-21", upstream()), []);
	assert.equal(JSON.parse(readFileSync(join(root, stamp), "utf8")).reviewed, "2026-12-21");
});
