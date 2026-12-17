// Join the Rust syntax view to Bash's own observations, without splitting or replaying a script.
import { execFile } from "node:child_process";
import { type FileHandle, mkdtemp, open, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getPackageDir } from "../config.ts";
import type { BashOperations } from "./tools/bash.ts";

interface Stage {
	text: string;
	first: number;
	last: number;
}

interface Pipeline {
	condition: "" | "&&" | "||";
	stages: Stage[];
	group: boolean;
}

export interface BashRow {
	condition: Pipeline["condition"];
	commands: string[];
	result: { kind: "skipped" } | { kind: "done"; codes: number[]; ms: number };
}

// This is a display helper, not a shell. Never put its output into argv, an approval, or BASH_ENV.
async function parse(command: string, signal?: AbortSignal): Promise<Pipeline[] | undefined> {
	const binary = resolve(getPackageDir(), "../../.artifacts/bash-view/release/ciel-bash-view");
	const text = await new Promise<string>((done) => {
		const child = execFile(binary, { timeout: 1000, signal, maxBuffer: 512 * 1024 }, (err, stdout) =>
			done(err ? "" : stdout),
		);
		child.stdin?.on("error", () => {});
		child.stdin?.end(command);
	});
	if (!text) return;
	const plan: unknown = JSON.parse(text);
	if (
		Array.isArray(plan) &&
		plan.length > 0 &&
		plan.length <= 128 &&
		plan.every(
			(row) =>
				["", "&&", "||"].includes(row?.condition) &&
				typeof row.group === "boolean" &&
				Array.isArray(row.stages) &&
				row.stages.length > 0 &&
				row.stages.length <= 128 &&
				row.stages.every(
					(s: Partial<Stage>) =>
						typeof s?.text === "string" && Number.isInteger(s.first) && Number.isInteger(s.last),
				),
		)
	)
		return plan;
}

// DEBUG runs before each foreground stage and once before the EXIT handler.
// The next boundary has the previous pipeline's status. Never log expanded argv or output.
// Expand LINENO on the first line of the trap: Bash counts newlines in the handler.
const observer = `unset BASH_ENV
if [[ -n \${EPOCHREALTIME-} ]] && { exec {__ciel_fd}>>"\${BASH_SOURCE[0]}.events"; } 2>/dev/null; then
  __ciel_count=0
  trap 'builtin printf "end\\n" 2>/dev/null >&"$__ciel_fd" || :' EXIT
  trap 'if ! builtin printf "%s %s %s %s\\n" "$EPOCHREALTIME" "$LINENO" "$?" "\${PIPESTATUS[*]}" 2>/dev/null >&"$__ciel_fd" || (( ++__ciel_count > 512 )); then
      trap - DEBUG EXIT
    fi
  ' DEBUG
fi
`;

interface Boundary {
	time: number;
	line: number;
	code: number;
	pipes: number[];
}

function observations(text: string): Boundary[] {
	const events: Boundary[] = [];
	for (const row of text.trimEnd().split("\n")) {
		if (!/^\d+[.,]\d+ \d+ \d{1,3}( \d{1,3})+$/.test(row)) return [];
		const [time, line, code, ...pipes] = row.replace(",", ".").split(" ").map(Number);
		if (!Number.isFinite(time) || code > 255 || pipes.some((n) => n > 255)) return [];
		events.push({ time, line, code, pipes });
	}
	return events;
}

function measured(plan: Pipeline[], events: Boundary[], exitCode: number): BashRow[] | undefined {
	const end = events.length - 1;
	if (end < 1 || events[end].code !== exitCode) return;
	const rows: BashRow[] = [];
	let i = 0;
	for (const { condition, stages, group } of plan) {
		const commands = stages.map((s) => s.text);
		const start = events[i];
		if (i === end || (condition === "&&" && start.code !== 0) || (condition === "||" && start.code === 0)) {
			rows.push({ condition, commands, result: { kind: "skipped" } });
			continue;
		}
		for (const stage of stages) {
			if (i >= end || events[i].line < stage.first || events[i].line > stage.last) return;
			i++;
			// Loops and branches are timed as one block. Their inner events may repeat.
			if (group) {
				while (i < end && events[i].line >= stage.first && events[i].line <= stage.last) i++;
			}
		}
		const next = events[i];
		const ms = Math.round((next.time - start.time) * 1000);
		if (ms < 0) return;
		const codes = stages.length === 1 ? [next.code] : next.pipes;
		if (codes.length !== stages.length) return;
		rows.push({ condition, commands, result: { kind: "done", codes, ms } });
	}
	return i === end ? rows : undefined;
}

// Both local executors receive the same unmodified -c argument. The private startup
// file is only used for multi-command Bash; existing startup hooks take precedence.
export async function runBashWithView(
	shell: BashOperations,
	command: string,
	cwd: string,
	options: Parameters<BashOperations["exec"]>[2],
): ReturnType<BashOperations["exec"]> {
	if (
		!options.env ||
		options.env.BASH_ENV !== undefined ||
		options.env.SHELLOPTS ||
		options.env.BASHOPTS ||
		Object.keys(options.env).some((key) => key.startsWith("BASH_FUNC_") || key.startsWith("__ciel_")) ||
		command.length > 65536 ||
		// DEBUG changes $_ and exposes shell-local state. Leave introspection,
		// tracing, custom descriptors and alternate startup code to Bash alone.
		/\b(trap|exec|eval|source|shopt|__ciel_\w*|BASH_ENV|EPOCHREALTIME|LINENO|IFS|BASH_COMMAND|BASH_SOURCE|BASH_XTRACEFD)\b/.test(
			command,
		) ||
		/\$\{?_\b|(?:^|[\s;])set(?:\s+-\w*[xTv]|\s+-o\s+(?:xtrace|functrace|verbose)|\s*(?:$|[;\n]))|(?:^|[\s;])\.\s/.test(
			command,
		) ||
		/[<>]&(?:[3-9]|\d\d+)|(?:[3-9]|\d\d+)[<>]/.test(command)
	) {
		return shell.exec(command, cwd, options);
	}
	const plan = await parse(command, options.signal).catch(() => undefined);
	if (!plan) return shell.exec(command, cwd, options);
	// A block consumes a variable number of DEBUG events. If the next command
	// shares its last line we can't tell which events belong to the block.
	if (plan.some((row, i) => row.group && row.stages[0].last === plan[i + 1]?.stages[0].first)) {
		return shell.exec(command, cwd, options);
	}
	let dir: string | undefined;
	let file: FileHandle | undefined;
	let env = options.env;
	const multi = plan.length > 1 || plan[0].stages.length > 1;
	try {
		// Bash expands BASH_ENV before opening it. Use only plain absolute temp paths.
		if (multi && /^\/[a-zA-Z0-9._/ -]*$/.test(tmpdir())) {
			try {
				dir = await mkdtemp(join(tmpdir(), "ciel-bash-"));
				const hook = join(dir, "start");
				file = await open(`${hook}.events`, "wx+", 0o600);
				await writeFile(hook, observer, { flag: "wx", mode: 0o600 });
				env = { ...env, BASH_ENV: hook };
			} catch {
				// Observability is optional. The tool itself still runs exactly once.
			}
		}
		const started = performance.now();
		const result = await shell.exec(command, cwd, { ...options, env });
		const ms = Math.round(performance.now() - started);
		if (result.exitCode === null) return result;
		if (!multi) {
			return {
				...result,
				rows: [
					{
						condition: "",
						commands: [plan[0].stages[0].text],
						result: { kind: "done", codes: [result.exitCode], ms },
					},
				],
			};
		}
		if (!file) return result;
		const bytes = Buffer.alloc(65536);
		const read = await file.read(bytes, 0, bytes.length, 0).catch(() => undefined);
		const text = bytes.toString("utf8", 0, read?.bytesRead ?? 0);
		if (!text.endsWith("\nend\n")) return result;
		const rows = measured(plan, observations(text.slice(0, -4)), result.exitCode);
		return rows ? { ...result, rows } : result;
	} finally {
		await file?.close().catch(() => {});
		if (dir) {
			await unlink(join(dir, "start")).catch(() => {});
			await unlink(join(dir, "start.events")).catch(() => {});
			await rmdir(dir).catch(() => {});
		}
	}
}
