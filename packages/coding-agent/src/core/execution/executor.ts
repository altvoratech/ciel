// Session-owned native operations. Tool formatting, diffs and mutation queues stay shared.
import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { dirname } from "node:path";
import { PassThrough } from "node:stream";
import { detectSupportedImageMimeType } from "../../utils/mime.ts";
import {
	cacheShellConfig,
	getShellConfig,
	getShellEnv,
	SHELL_COMMAND_ENV_VAR,
	type ShellConfig,
} from "../../utils/shell.ts";
import { type BashOperations, createLocalBashOperations, resolveTimeoutMs } from "../tools/bash.ts";
import type { ToolsOptions } from "../tools/index.ts";
import { pathExists } from "../tools/path-utils.ts";
import { createLocalPowerShellOperations } from "../tools/powershell.ts";
import { DEFAULT_MAX_BYTES, truncateHead } from "../tools/truncate.ts";
import { runBashWithView } from "./bash-view.ts";
import { ExecutorConnection } from "./executor-connection.ts";

const chunkSize = 256 * 1024;

class SearchProcess extends EventEmitter<{ close: [number | null]; error: [Error] }> {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly controller = new AbortController();
	get killed(): boolean {
		return this.controller.signal.aborted;
	}
	kill(): void {
		this.controller.abort();
	}
}

export type SearchSpawn = (program: string, args: string[], cwd?: string) => SearchProcess;

function handleOf(json: Record<string, unknown>): number {
	if (typeof json.handle !== "number" || !Number.isSafeInteger(json.handle))
		throw new Error("Invalid executor handle");
	return json.handle;
}

export function bashTimeoutSeconds(value = process.env.CIEL_BASH_TIMEOUT_SECONDS): number {
	const seconds = Number(value);
	return seconds >= 0.001 && seconds * 1000 <= 2147483647 ? seconds : 600;
}

// "node" names the default explicitly and selects no native tool.
const executorTools = ["node", "rust", "bash", "read", "write", "edit", "ls", "grep", "find", "powershell"];

/** A misspelled name would silently keep Node, so the comparison would measure the wrong executor. */
export function executorSelection(value = process.env.CIEL_EXECUTOR): Set<string> {
	const names = (value ?? "")
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	const unknown = names.filter((name) => !executorTools.includes(name));
	if (unknown.length)
		throw new Error(`Unknown CIEL_EXECUTOR value: ${unknown.join(", ")}. Valid: ${executorTools.join(", ")}.`);
	return new Set(names);
}

export class Executor {
	private readonly enabled = executorSelection();
	private current?: ExecutorConnection;
	private closed = false;

	private connection(): ExecutorConnection {
		if (this.closed) throw new Error("Executor closed");
		if (!this.current || this.current.closed) this.current = new ExecutorConnection();
		if (this.current.busy) throw new Error("Ciel executor busy. Operation not started.");
		return this.current;
	}

	close(): void {
		this.closed = true;
		this.current?.close();
	}

	private async *chunks(
		path: string,
		{ signal, limit }: { signal?: AbortSignal; limit?: number } = {},
	): AsyncGenerator<Buffer> {
		const conn = this.connection();
		const { json } = await conn.request({ op: "open", path, noFollow: false }, { signal });
		const handle = handleOf(json);
		try {
			const info = json.info;
			if (!info || typeof info !== "object" || !("size" in info) || typeof info.size !== "number")
				throw new Error("Invalid file metadata");
			let remaining = Math.min(limit ?? Infinity, info.size || Infinity);
			while (remaining > 0) {
				if (signal?.aborted) throw new Error("Operation aborted");
				const { payload } = await conn.request(
					{ op: "pread", handle, length: Math.min(chunkSize, remaining) },
					{ signal },
				);
				if (!payload.length) break;
				yield payload;
				remaining -= payload.length;
			}
		} finally {
			await conn.request({ op: "close", handle });
		}
	}

	private async readFile(path: string, limit?: number): Promise<Buffer> {
		const buffers: Buffer[] = [];
		for await (const chunk of this.chunks(path, { limit })) buffers.push(chunk);
		return buffers.length === 1 ? buffers[0] : Buffer.concat(buffers);
	}

	private async writeFile(path: string, content: string | Buffer, parents = false, noFollow = false): Promise<void> {
		const conn = this.connection();
		const bytes = Buffer.from(content);
		const keep = bytes.length > chunkSize;
		const { json } = await conn.request(
			{ op: "write", path, append: false, parents, keep, noFollow },
			{ payload: bytes.subarray(0, chunkSize) },
		);
		if (!keep) return;
		const handle = handleOf(json);
		try {
			for (let pos = chunkSize; pos < bytes.length; pos += chunkSize) {
				await conn.request({ op: "writeChunk", handle }, { payload: bytes.subarray(pos, pos + chunkSize) });
			}
		} finally {
			await conn.request({ op: "close", handle });
		}
	}

	/**
	 * Write a file for a session feature that is not a tool call. Missing parent directories are created, then `mode` is set.
	 * A symbolic link at `path`, or a file with other hard links, is refused instead of written through. The mode is set
	 * by path afterwards, so a link swapped in after the write can still have its mode changed (not its bytes).
	 */
	async writeBytes(path: string, content: Buffer, mode: number): Promise<void> {
		await this.writeFile(path, content, true, true);
		const env = { PATH: process.env.PATH };
		const code = await this.run(["chmod", mode.toString(8), "--", path], dirname(path), env, () => {});
		if (code !== 0) throw new Error("Could not set file permissions");
	}

	/** Remove one file for a session feature that is not a tool call. */
	async removeFile(path: string): Promise<void> {
		await this.connection().request({ op: "rm", path, recursive: false, force: false });
	}

	private async readdir(path: string, directories?: Map<string, boolean>, signal?: AbortSignal): Promise<string[]> {
		const conn = this.connection();
		const handle = handleOf((await conn.request({ op: "opendir", path }, { signal })).json);
		const names: string[] = [];
		try {
			for (;;) {
				const { json } = await conn.request({ op: "readdir", handle, max: 512 }, { signal });
				if (!Array.isArray(json.entries) || typeof json.done !== "boolean")
					throw new Error("Invalid directory result");
				for (const entry of json.entries) {
					if (typeof entry?.name !== "string") throw new Error("Invalid directory entry");
					const kind = entry.info?.kind;
					if (kind === "file" || kind === "directory" || kind === "other")
						directories?.set(entry.name, kind === "directory");
					names.push(entry.name);
				}
				if (json.done) return names;
			}
		} finally {
			await conn.request({ op: "close", handle });
		}
	}

	private async stat(path: string) {
		const conn = this.connection();
		let { json } = await conn.request({ op: "lstat", path });
		if (json.kind === "symlink") {
			const target = await conn.request({ op: "realpath", path });
			json = (await conn.request({ op: "lstat", path: target.json.path })).json;
		}
		return { isDirectory: () => json.kind === "directory" };
	}

	// `process` preserves raw streams and kills remaining descendants when the leader exits.
	async run(
		argv: string[],
		cwd: string,
		env: NodeJS.ProcessEnv,
		output: (data: Buffer, stream: "stdout" | "stderr") => void,
		signal?: AbortSignal,
		stdin?: string,
	): Promise<number> {
		const conn = this.connection();
		const { json } = await conn.request(
			{ op: "process", argv, cwd, env, inheritEnv: false },
			{
				signal,
				timeoutMs: false,
				event: (target, { json, payload }) => {
					if (json.kind === "started") {
						// A short-lived process may already have closed stdin (EBADF).
						const finish = async () => {
							if (stdin) await conn.request({ op: "processWrite", target }, { payload: Buffer.from(stdin) });
							await conn.request({ op: "processCloseStdin", target });
						};
						void finish().catch((e: unknown) => {
							if (!(e instanceof Error && "code" in e && e.code === "EBADF")) conn.close();
						});
					} else if (json.kind === "output" && (json.stream === "stdout" || json.stream === "stderr")) {
						output(payload, json.stream);
					} else conn.close();
				},
			},
		);
		if (typeof json.exitCode !== "number") throw new Error("Invalid executor exit code");
		return json.exitCode;
	}

	private readonly spawn: SearchSpawn = (program, args, cwd = process.cwd()) => {
		const child = new SearchProcess();
		const finish = (code: number | null) => {
			child.stdout.end();
			child.stderr.end();
			child.emit("close", code);
		};
		void this.run(
			[program, ...args],
			cwd,
			process.env,
			(data, stream) => child[stream].write(data),
			child.controller.signal,
		).then(finish, (error: Error) => {
			if (!child.killed) child.emit("error", error);
			finish(null);
		});
		return child;
	};

	private readonly shell = (name: string, resolve: () => ShellConfig): BashOperations => ({
		exec: async (command, cwd, { env = getShellEnv(), signal, timeout, onData }) => {
			const ms = resolveTimeoutMs(timeout);
			if (signal?.aborted) throw new Error("aborted");
			const config = resolve();
			try {
				await access(cwd);
			} catch {
				throw new Error(`Working directory does not exist: ${cwd}\nCannot execute ${name} commands.`);
			}
			const argv = [config.shell, ...config.args];
			if (config.commandTransport === "env") env = { ...env, [SHELL_COMMAND_ENV_VAR]: command };
			else if (config.commandTransport !== "stdin") argv.push(command);
			const deadline = ms === undefined ? undefined : AbortSignal.timeout(Math.ceil(ms));
			const stop = deadline && signal ? AbortSignal.any([signal, deadline]) : (deadline ?? signal);
			try {
				const exitCode = await this.run(
					argv,
					cwd,
					env,
					onData,
					stop,
					config.commandTransport === "stdin" ? command : undefined,
				);
				return { exitCode };
			} catch (error) {
				// The bridge may close after an unanswered cancel; the deadline still explains the stop.
				if (deadline?.aborted && !signal?.aborted) throw new Error(`timeout:${timeout}`, { cause: error });
				throw error;
			}
		},
	});

	bash(shellPath?: string): BashOperations {
		return this.enabled.has("rust") || this.enabled.has("bash")
			? this.shell(
					"bash",
					cacheShellConfig(() => getShellConfig(shellPath)),
				)
			: createLocalBashOperations({ shellPath });
	}

	tools(autoResizeImages: boolean, commandPrefix?: string, shellPath?: string): ToolsOptions {
		const use = (name: string) => this.enabled.has("rust") || this.enabled.has(name);
		const bash = this.bash(shellPath);
		const options: ToolsOptions = {
			bash: {
				commandPrefix,
				shellPath,
				operations: {
					exec: (command, cwd, opts) => {
						const options = { ...opts, timeout: opts.timeout ?? bashTimeoutSeconds() };
						return process.platform === "win32" || shellPath || getShellConfig().shell !== "/bin/bash"
							? bash.exec(command, cwd, options)
							: runBashWithView(bash, command, cwd, options);
					},
				},
			},
			read: { autoResizeImages },
		};
		const readFile = (path: string) => this.readFile(path);
		const writeFile = (path: string, content: string) => this.writeFile(path, content);
		if (use("read"))
			options.read = {
				autoResizeImages,
				operations: {
					localPaths: true,
					access: (path) => access(path, constants.R_OK),
					readFile,
					detectImageMimeType: async (path) => detectSupportedImageMimeType(await this.readFile(path, 4100)),
					createReadStream: (path, opts) => this.chunks(path, opts),
					selectLines: async (path, startLine, endLine, signal) => {
						// Include the first byte over the cap and one more: a final LF alone is not a new line.
						const length = DEFAULT_MAX_BYTES + 2;
						const { json, payload } = await this.connection().request(
							{ op: "readText", path, startLine, endLine, length },
							{ signal },
						);
						const { totalFileLines, totalBytes, totalLines, firstLineBytes } = json;
						if (
							typeof totalFileLines !== "number" ||
							typeof totalBytes !== "number" ||
							typeof totalLines !== "number" ||
							typeof firstLineBytes !== "number" ||
							payload.length !== Math.min(length, totalBytes)
						)
							throw new Error("Invalid executor text result");
						return {
							totalFileLines,
							firstLineBytes,
							truncation: { ...truncateHead(payload.toString()), totalBytes, totalLines },
						};
					},
				},
			};
		if (use("write"))
			options.write = {
				operations: {
					writeFile,
					mkdir: async (path) => {
						await this.connection().request({ op: "mkdir", path, recursive: true });
					},
				},
			};
		if (use("edit"))
			options.edit = {
				operations: {
					localPaths: true,
					readFile,
					writeFile,
					access: (path) => access(path, constants.R_OK | constants.W_OK),
				},
			};
		if (use("ls"))
			options.ls = {
				operations: {
					stat: (path) => this.stat(path),
					readdir: (path, opts) => this.readdir(path, opts?.directories, opts?.signal),
					exists: pathExists,
				},
			};
		if (use("grep")) options.grep = { spawn: this.spawn };
		if (use("find")) options.find = { spawn: this.spawn };
		if (use("powershell")) options.powershell = { operations: createLocalPowerShellOperations(this.shell) };
		return options;
	}
}
