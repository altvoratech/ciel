// Refuses to build with a compiler, a runtime or npm modules other than the pinned ones. `make build` and the test
// targets depend on it. It reads each version from the file that the tool itself reads, needs no network, and prints
// nothing when everything matches.
// Usage: node scripts/toolchain.mjs
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUST_FILE = "packages/env/daemon/rust-toolchain.toml";
const SOURCES = { go: "go.mod", rust: RUST_FILE, node: "package.json" };

/** The version each tool must have. mise.toml repeats go, rust and node; a difference is an error. */
export function pins(root) {
	const read = (name) => readFileSync(join(root, name), "utf8");
	const { runtime, packageManager } = JSON.parse(read("package.json")).devEngines;
	const pinned = {
		go: read("go.mod").match(/^go (\S+)/m)[1],
		rust: read(RUST_FILE).match(/^channel = "(.+)"/m)[1],
		node: runtime.version,
		npm: packageManager.version,
	};
	if (!existsSync(join(root, "mise.toml"))) return pinned;
	const mise = Object.fromEntries(
		[...read("mise.toml").matchAll(/^(go|rust|node|bun) = "(.+)"/gm)].map(([, tool, version]) => [tool, version]),
	);
	for (const [tool, file] of Object.entries(SOURCES)) {
		if (mise[tool] && mise[tool] !== pinned[tool]) {
			throw new Error(`mise.toml fixa ${tool} ${mise[tool]}, mas ${file} fixa ${pinned[tool]}`);
		}
	}
	if (!mise.bun) return pinned;
	if (!existsSync(join(root, "bun.lock"))) throw new Error("mise.toml fixa bun, mas falta bun.lock");
	return { ...pinned, bun: mise.bun };
}

/** The tools whose version is not exactly the pinned one, with the command that installs it. */
export function mismatches(pinned, found) {
	const fixes = {
		go: (version) => `instale o Go ${version}`,
		rust: (version) => `rustup toolchain install ${version}`,
		node: (version) => `nvm install ${version}`,
		npm: (version) => `npm install -g npm@${version}`,
		bun: (version) => `instale o Bun ${version}`,
	};
	return Object.entries(pinned)
		.filter(([tool, expected]) => found[tool] !== expected)
		.map(([tool, expected]) => ({ tool, expected, found: found[tool], fix: `${fixes[tool](expected)} ou mise install` }));
}

/**
 * The npm modules that are missing or have another version than in the lockfile. Both arguments are the `packages`
 * field of a lockfile. Links are workspaces; optional packages are often for other platforms.
 */
export function staleModules(lock, installed) {
	return Object.entries(lock)
		.filter(([path, entry]) => path.includes("node_modules/") && !entry.link && !entry.optional && !entry.devOptional)
		.filter(([path, entry]) => installed[path]?.version !== entry.version)
		.map(([path, entry]) => `${path}: ${installed[path]?.version ?? "ausente"}, esperado ${entry.version}`);
}

/** What a command prints, or undefined when it is missing or fails. */
function output(command, ...args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	return result.status === 0 ? result.stdout.trim() : undefined;
}

function problems(root) {
	const pinned = pins(root);
	const found = {
		go: output("go", "env", "GOVERSION")?.split(" ")[0].replace(/^go/, ""),
		rust: output("rustc", "--version")?.split(" ")[1],
		node: process.versions.node,
		npm: output("npm", "--version"),
		...(pinned.bun && { bun: output("bun", "--version") }),
	};
	const wrong = mismatches(pinned, found).map(
		(entry) => `${entry.tool}: ${entry.found ?? "não encontrado"}, esperado ${entry.expected}. Corrija com: ${entry.fix}`,
	);
	const packages = (name) => JSON.parse(readFileSync(join(root, name), "utf8")).packages;
	const installed = "node_modules/.package-lock.json";
	const stale = existsSync(join(root, installed))
		? staleModules(packages("package-lock.json"), packages(installed))
		: ["node_modules ausente"];
	if (stale.length > 0) {
		const more = stale.length > 3 ? ` e mais ${stale.length - 3}` : "";
		wrong.push(`dependências npm: ${stale.slice(0, 3).join("; ")}${more}. Corrija com: npm ci --ignore-scripts`);
	}
	return wrong;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	let found;
	try {
		found = problems(process.cwd());
	} catch (error) {
		found = [error.message];
	}
	for (const problem of found) console.error(`[toolchain] ${problem}`);
	process.exitCode = found.length === 0 ? 0 : 1;
}
