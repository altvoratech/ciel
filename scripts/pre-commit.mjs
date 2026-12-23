// Runs from .husky/pre-commit: the lockfile guard, the documentation guard (compiled from source, so it is never
// stale), then `npm run check`, whose formatter may rewrite staged files.
// The formatting of a fully staged file enters the commit. A partially staged file is never staged again: that would
// commit the hunks left out on purpose, and in a shared checkout they may belong to another session.
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const names = (...args) => git("diff", "--name-only", "-z", ...args).split("\0").filter(Boolean);
const unstaged = (path) => git("--literal-pathspecs", "diff", "--binary", "--", path);

function run(command, args) {
	const result = spawnSync(command, args, { stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(1);
}

const staged = names("--cached", "--diff-filter=ACMR");
const modified = new Set(names());
const partial = new Map(staged.filter((path) => modified.has(path)).map((path) => [path, unstaged(path)]));

run(process.execPath, [fileURLToPath(new URL("./check-lockfile-commit.mjs", import.meta.url))]);
run("go", ["-C", "go", "run", "./cmd/ciel-docguard", "pre-commit"]);
run("npm", ["run", "check"]);

const rewritten = [...partial].filter(([path, before]) => unstaged(path) !== before).map(([path]) => path);
if (rewritten.length > 0) {
	console.error("The check rewrote files that are only partially staged. Stage the formatting and commit again:");
	for (const path of rewritten) console.error(`  - ${path}`);
	process.exit(1);
}
const complete = staged.filter((path) => !partial.has(path));
if (complete.length > 0) git("--literal-pathspecs", "add", "--", ...complete);
