// Builds, checks and tests Go, Rust and TypeScript. Each task is the npm script of the same name: `npm run test:go`.
// `node scripts/tasks.mjs test:go test:rust` runs several, and a prerequisite they share runs once.
// Every Go and Rust command uses exactly the pinned version, in any folder: a newer local Go is replaced, and rustup
// uses the workspace pin even when invoked from the checkout root.
// Commands run one after another, without a shell, and the first failure stops the run.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pins } from "./toolchain.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WINDOWS = process.platform === "win32";
const EXE = WINDOWS ? ".exe" : "";
const VITEST = "../../node_modules/vitest/dist/cli.js";
const BASH_VIEW = ["--locked", "--manifest-path", "rust/Cargo.toml", "-p", "ciel-bash-view", "--target-dir", "build/bash-view"];
const RUST = { CIEL_EXECUTOR: "rust" };

function start(command, args, { cwd = ".", env, stdio = "inherit" } = {}) {
	const line = [command === process.execPath ? "node" : command, ...args].join(" ");
	console.log(`$ ${line}`);
	const { go, rust } = pins(ROOT);
	const result = spawnSync(command, args, {
		cwd: join(ROOT, cwd),
		env: { ...process.env, GOTOOLCHAIN: `go${go}`, RUSTUP_TOOLCHAIN: rust, ...env },
		stdio,
		encoding: "utf8",
		// npm is a batch file on Windows, and Node starts those only through a shell.
		shell: WINDOWS && command === "npm",
	});
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${line}: ${result.signal ?? `exit ${result.status}`}`);
	return result.stdout;
}

const node = (args, options) => start(process.execPath, args, options);
const npm = (...args) => start("npm", args);
const go = (args, env) => start("go", ["-C", "go", ...args], { env });
const buildDaemon = () => node(["packages/env/scripts/build-daemon.mjs"]);

/** Replaces `to` only when the content differs. The rename keeps a running copy intact. */
function install(from, to) {
	const [source, target] = [join(ROOT, from), join(ROOT, to)];
	if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) return;
	copyFileSync(source, `${target}.new`);
	chmodSync(`${target}.new`, 0o755);
	renameSync(`${target}.new`, target);
}

/** Builds `name` with coverage, runs `script` against it and prints what the binaries covered. */
function coverBinary(name, script, folder) {
	const binary = `bin/${name}-cover${EXE}`;
	go(["build", "-cover", "-o", `../${binary}`, `./cmd/${name}`]);
	const data = mkdtempSync(join(ROOT, "coverage", `${folder}.`));
	node([script, binary], { env: { GOCOVERDIR: data } });
	go(["tool", "covdata", "percent", `-i=${data}`]);
}

/** Each task: what must run before it, and its own commands. */
export const TASKS = {
	toolchain: { run: () => node(["scripts/toolchain.mjs"]) },
	// The pinned versions must be reviewed every 30 days. The review needs network; the freshness check does not.
	"toolchain:fresh": { run: () => node(["scripts/toolchain.mjs", "--fresh"]) },
	"toolchain:review": { run: () => node(["scripts/toolchain.mjs", "--review"]) },
	hooks: { run: () => node(["scripts/git-hooks.mjs"]) },

	// `go install` skips the link step when a binary is current, so an unchanged rebuild takes a fraction of a second.
	"build:native": {
		needs: ["toolchain", "hooks"],
		run() {
			go(["install", "./cmd/..."], { GOBIN: join(ROOT, "bin") });
			start("cargo", ["build", ...BASH_VIEW, "--release"]);
			install(`build/bash-view/release/ciel-bash-view${EXE}`, `bin/ciel-bash-view${EXE}`);
			buildDaemon();
		},
	},
	build: {
		needs: ["build:native"],
		run() {
			npm("run", "hydrate:model-data");
			npm("run", "build:ts");
		},
	},
	"build:offline": { needs: ["build:native"], run: () => npm("run", "build:ts") },
	"build:web": { needs: ["build:native"], run: () => npm("--prefix", "web", "run", "build") },

	check: { run: () => node(["scripts/check.mjs"]) },
	"check:go": {
		needs: ["toolchain"],
		run() {
			const files = start("gofmt", ["-l", "go/cmd", "go/internal"], { stdio: ["ignore", "pipe", "inherit"] }).trim();
			if (files !== "") throw new Error(`run gofmt -w on:\n${files}`);
			go(["vet", "./..."]);
		},
	},
	// Strict static analysis. The Rust daemon comes from Pi and is not reformatted, so its syncs stay free of conflicts.
	lint: {
		needs: ["check:go", "check"],
		run() {
			go(["tool", "staticcheck", "./..."]);
			go(["mod", "verify"]);
			go(["mod", "tidy", "-diff"]);
			start("cargo", ["clippy", ...BASH_VIEW, "--all-targets", "--", "-D", "warnings"]);
			start("cargo", ["fmt", "--check", "--manifest-path", "rust/Cargo.toml", "-p", "ciel-bash-view"]);
			start("cargo", ["clippy", "-p", "pi-env", "--locked", "--all-targets", "--", "-D", "warnings"], { cwd: "rust" });
		},
	},
	// Without arguments it reads the working tree, which needs the daemon. The other modes read only Git.
	"docs-guard": {
		run(args) {
			const mode = args.length > 0 ? args : ["workspace"];
			if (mode[0] === "workspace") {
				TASKS.toolchain.run();
				buildDaemon();
			}
			go(["run", "./cmd/ciel-docguard", ...mode]);
		},
	},

	"test:go": { needs: ["toolchain"], run: () => go(["test", "./..."]) },
	"test:race": { needs: ["toolchain"], run: () => go(["test", "-race", "./..."]) },
	"test:rust": {
		needs: ["toolchain"],
		run() {
			start("cargo", ["test", ...BASH_VIEW]);
			start("cargo", ["test", "-p", "pi-env", "--locked"], { cwd: "rust" });
		},
	},
	"test:contract": {
		needs: ["build:native"],
		run() {
			node(["scripts/ciel-read-contract.mjs"], { env: RUST });
			const suites = ["local", "connection", "process", "remote-abort"].map((name) => `test/${name}.test.ts`);
			node([VITEST, "--run", ...suites], { cwd: "packages/env" });
			go(["test", "-race", "-count=1", "./internal/executor", "./cmd/ciel-executor", "./internal/projectmap", "./cmd/ciel-map"]);
		},
	},
	"test:integration": {
		needs: ["build:native"],
		run() {
			node(["scripts/ciel-smoke.mjs", "bin/ciel"], { env: RUST });
			const suites = [
				"bash-view",
				"suite/agent-session-governance",
				"suite/agent-session-executor",
				"suite/agent-session-bash-persistence",
				"suite/agent-session-modes",
				"suite/agent-session-delegate",
				"suite/plan-tracking",
				"suite/native-subagent",
				"suite/native-session-controls",
				"suite/native-runtime-tools",
				"suite/tasklist-panel",
				"git-runner",
				"git-checkpoint",
				"git-merge-and-resolve",
				"qwen-levels",
				"system-prompt-updates",
			].map((name) => `test/${name}.test.ts`);
			node([VITEST, "--run", ...suites], { cwd: "packages/coding-agent", env: RUST });
		},
	},
	// The same conversation as test:integration, on the TypeScript sources through scripts/ciel-dev.sh.
	"test:dev": { run: () => node(["scripts/ciel-smoke.mjs", "--source"], { env: RUST }) },
	"test:web": {
		needs: ["build:web"],
		run() {
			npm("--prefix", "web", "run", "check");
			npm("--prefix", "web", "run", "verify");
			node(["web/smoke.mjs"]);
		},
	},
	coverage: {
		needs: ["build:web"],
		run() {
			mkdirSync(join(ROOT, "coverage"), { recursive: true });
			go(["test", "-coverprofile=../coverage/go.out", "./..."]);
			go(["tool", "cover", "-func=../coverage/go.out"]);
			coverBinary("ciel", "scripts/ciel-smoke.mjs", "cli");
			coverBinary("ciel-server", "web/smoke.mjs", "web");
		},
	},

	// What the pre-push hook runs after the documentation guard.
	"verify:push": {
		needs: ["toolchain:fresh", "check:go", "check", "build:native", "test:go"],
		run: () => npm("run", "test:scripts"),
	},
	"verify:cli": { needs: ["lint", "test:race", "test:rust", "test:contract", "test:integration", "test:dev"] },
	verify: { needs: ["verify:cli", "test:web"] },
};

/** The tasks to run for `names`, each once and after what it needs. */
export function plan(names) {
	const order = new Set();
	const add = (name) => {
		if (!Object.hasOwn(TASKS, name)) throw new Error(`unknown task ${name}. Tasks: ${Object.keys(TASKS).join(", ")}`);
		if (order.has(name)) return;
		for (const need of TASKS[name].needs ?? []) add(need);
		order.add(name);
	};
	for (const name of names) add(name);
	return [...order];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const names = process.argv.slice(2);
	// Only docs-guard takes arguments: a mode and, for `range`, the commits.
	const args = names[0] === "docs-guard" ? names.splice(1) : [];
	try {
		if (names.length === 0) throw new Error(`name a task: ${Object.keys(TASKS).join(", ")}`);
		for (const name of plan(names)) TASKS[name].run?.(args);
	} catch (error) {
		console.error(`[tasks] ${error.message}`);
		process.exitCode = 1;
	}
}
