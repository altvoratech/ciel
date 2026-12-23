// Refuses to build with a compiler, a runtime or npm modules other than the pinned ones. The build and test tasks of
// tasks.mjs depend on it. It reads each version from the file that the tool itself reads, needs no network, and prints
// nothing when everything matches.
// The pins also expire: `--fresh` (push and CI, no network) refuses a review older than REVIEW_DAYS, and `--review`
// asks the official release lists and renews the date only when no pin is outdated.
// Usage: node scripts/toolchain.mjs [--fresh | --review]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUST_FILE = "rust/rust-toolchain.toml";
const REVIEW_FILE = "scripts/toolchain-review.json";
export const REVIEW_DAYS = 30;
const SOURCES = { go: "go/go.mod", rust: RUST_FILE, node: "package.json" };

/** The version each tool must have. mise.toml repeats go, rust and node; a difference is an error. */
export function pins(root) {
	const read = (name) => readFileSync(join(root, name), "utf8");
	const { runtime, packageManager } = JSON.parse(read("package.json")).devEngines;
	const pinned = {
		go: read("go/go.mod").match(/^go (\S+)/m)[1],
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
 * The npm modules that are missing, have another version than in the lockfile, or are no longer in it. Both arguments
 * are the `packages` field of a lockfile. Links are workspaces; optional packages are often for other platforms.
 */
export function staleModules(lock, installed) {
	const wrong = Object.entries(lock)
		.filter(([path, entry]) => path.includes("node_modules/") && !entry.link && !entry.optional && !entry.devOptional)
		.filter(([path, entry]) => installed[path]?.version !== entry.version)
		.map(([path, entry]) => `${path}: ${installed[path]?.version ?? "ausente"}, esperado ${entry.version}`);
	const left = Object.entries(installed)
		.filter(([path]) => !lock[path])
		.map(([path, entry]) => `${path}: ${entry.version}, fora do lockfile`);
	return [...wrong, ...left];
}

/** Why the last review no longer counts, or undefined. Both dates are YYYY-MM-DD. */
export function reviewProblem(reviewed, today) {
	const start = Date.parse(reviewed);
	// Date.parse accepts other formats and days such as November 31, so the date must come back unchanged.
	const valid = !Number.isNaN(start) && new Date(start).toISOString().slice(0, 10) === reviewed;
	const days = (Date.parse(today) - start) / 86_400_000;
	if (valid && days >= 0 && days <= REVIEW_DAYS) return undefined;
	return `a revisão das versões fixadas (${reviewed ?? "sem data"}) não vale em ${today}: o prazo é de ${REVIEW_DAYS} dias. Rode: npm run toolchain:review`;
}

/**
 * The pins with a newer release on their own line (Go 1.27.x, Node 24.x), or whose line left support. Rust only fixes
 * its newest stable release. npm must be the one that ships with the pinned Node.
 */
export async function outdated(pinned, fetchText) {
	const [goList, nodeList, rustChannel] = await Promise.all([
		fetchText("https://go.dev/dl/?mode=json"),
		fetchText("https://nodejs.org/dist/index.json"),
		fetchText("https://static.rust-lang.org/dist/channel-rust-stable.toml"),
	]);
	// Both lists are ordered from the newest release.
	const goReleases = JSON.parse(goList).map((release) => release.version.replace(/^go/, ""));
	const goLine = `${pinned.go.split(".").slice(0, 2).join(".")}.`;
	const lts = JSON.parse(nodeList).filter((release) => release.lts);
	const node = lts.find((release) => release.version.startsWith(`v${pinned.node.split(".")[0]}.`)) ?? lts[0];
	const latest = {
		go: goReleases.find((version) => version.startsWith(goLine)) ?? goReleases[0],
		node: node.version.slice(1),
		npm: node.npm,
		rust: rustChannel.match(/^\[pkg\.rustc\]\nversion = "(\S+)/m)[1],
	};
	return Object.entries(latest)
		.filter(([tool, version]) => pinned[tool] !== version)
		.map(([tool, version]) => ({ tool, pinned: pinned[tool], latest: version }));
}

/** Renews the review date when no pin is outdated; otherwise returns the problems and leaves the file alone. */
export async function review(root, today, fetchText) {
	let late;
	try {
		late = await outdated(pins(root), fetchText);
	} catch (error) {
		return [`não foi possível consultar as versões atuais: ${error.message}`];
	}
	if (late.length === 0) writeFileSync(join(root, REVIEW_FILE), `{ "reviewed": "${today}" }\n`);
	return late.map((entry) => `${entry.tool} ${entry.pinned} está atrasado: atualize para ${entry.latest}`);
}

/** What a command prints, or undefined when it is missing or fails. */
function output(command, ...args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	return result.status === 0 ? result.stdout.trim() : undefined;
}

// Under tasks.mjs, go and rustup fetch the pinned version by themselves, so no answer can also mean a failed download.
const missing = (tool) => (tool === "go" || tool === "rust" ? "não encontrado nem baixado" : "não encontrado");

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
		(entry) => `${entry.tool}: ${entry.found ?? missing(entry.tool)}, esperado ${entry.expected}. Corrija com: ${entry.fix}`,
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
		const root = process.cwd();
		const today = new Date().toISOString().slice(0, 10);
		if (process.argv[2] === "--review") {
			found = await review(root, today, async (url) => {
				const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
				if (!response.ok) throw new Error(`${url}: ${response.status}`);
				return response.text();
			});
		} else if (process.argv[2] === "--fresh") {
			const file = join(root, REVIEW_FILE);
			const reviewed = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).reviewed : undefined;
			found = [reviewProblem(reviewed, today)].filter(Boolean);
			const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
			if (found.length === 0 && reviewProblem(reviewed, nextWeek)) {
				console.error("[toolchain] aviso: a revisão das versões vence em até 7 dias. Rode: npm run toolchain:review");
			}
		} else found = problems(root);
	} catch (error) {
		found = [error.message];
	}
	for (const problem of found) console.error(`[toolchain] ${problem}`);
	process.exitCode = found.length === 0 ? 0 : 1;
}
