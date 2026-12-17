// Compare the local pi-env protocol with Node without a second execution runtime.
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Connection } from "../src/connection.ts";
import { daemon } from "./daemon.ts";

const client = new Connection({ command: [daemon] });
let cwd: string;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "ciel-protocol-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));
afterAll(() => client.close());

describe("local files", () => {
	it("rejects invalid targets, aborted opens and closed directory handles", async () => {
		const path = join(cwd, "file");
		writeFileSync(path, "");
		await expect(client.request("open", { path: cwd })).rejects.toMatchObject({ code: "EISDIR" });
		await expect(client.request("open", { path }, { signal: AbortSignal.abort() })).rejects.toMatchObject({
			code: "aborted",
		});
		for (const op of ["open", "opendir"]) {
			await expect(client.request(op, { path: join(cwd, "absent") })).rejects.toMatchObject({ code: "ENOENT" });
		}
		for (const op of ["opendir", "listFiles"]) {
			await expect(client.request(op, { path })).rejects.toMatchObject({ code: "ENOTDIR" });
		}
		const {
			json: { handle },
		} = await client.request("opendir", { path: cwd });
		rmSync(path);
		try {
			const { json } = await client.request("readdir", { handle, max: 10 });
			expect(json).toMatchObject({ entries: [], done: true });
		} finally {
			await client.request("close", { handle });
		}
		await expect(client.request("readdir", { handle, max: 1 })).rejects.toMatchObject({ code: "EBADF" });
	});

	it("scans decoded line ranges separately from the raw readText contract", async () => {
		const path = join(cwd, "lines");
		writeFileSync(path, "\ufeffone\nolá\nthree");
		const {
			json: { handle },
		} = await client.request("open", { path });
		try {
			const scan = (startLine: number, endLine?: number) =>
				client.request("scanLines", { handle, startLine, endLine });
			expect((await scan(0, 2)).json).toMatchObject({ newlines: 2, selectedBytes: 8, firstLineBytes: 3 });
			expect((await scan(1, 2)).json).toMatchObject({ start: 7, end: 11, selectedBytes: 4 });
			expect((await scan(4)).json).toMatchObject({ start: 17, end: 17, selectedBytes: 0 });
			await expect(scan(2, 2)).rejects.toMatchObject({ code: "EINVAL" });
		} finally {
			await client.request("close", { handle });
		}
	});

	it("matches Node after seeded sequences of writes, appends, truncations and renames", async () => {
		const local = join(cwd, "node");
		mkdirSync(local);
		for (let seed = 1; seed <= 60; seed++) {
			let state = seed;
			const next = () => {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				return state >>> 16;
			};
			let path = join(cwd, `${seed}/a`);
			let reference = join(local, String(seed));
			for (let step = 0; step < 25; step++) {
				const op = step === 0 ? 0 : next() % 4;
				if (op < 2) {
					const payload = Buffer.from(["", "\ufeffolá\r\n", "a\nb", "é".repeat(8193)][next() % 4]);
					if (next() % 3 === 0 && payload.length) payload[0] = 0xff;
					writeFileSync(reference, payload, { flag: op === 1 ? "a" : "w" });
					await client.request("write", { path, append: op === 1 }, { payload });
				} else if (op === 2) {
					const size = next() % 16;
					truncateSync(reference, size);
					await client.request("truncate", { path, size });
				} else {
					renameSync(reference, `${reference}x`);
					reference += "x";
					await client.request("rename", { path, to: `${path}x` });
					path += "x";
				}
				expect(readFileSync(path).equals(readFileSync(reference)), `seed ${seed}, step ${step}`).toBe(true);
			}
		}
	}, 30_000);

	it("keeps an open file across replacement and honors noFollow on the last component", async () => {
		const path = join(cwd, "link");
		const target = join(cwd, "target");
		writeFileSync(target, "old bytes");
		symlinkSync(target, path);
		await expect(client.request("open", { path, noFollow: true })).rejects.toMatchObject({ code: "SYMLINK" });
		const {
			json: { handle },
			session,
		} = await client.request("open", { path, noFollow: false });
		try {
			renameSync(target, join(cwd, "moved"));
			writeFileSync(target, "new text");
			const { payload } = await client.request("pread", { handle, offset: 4, length: 5 }, { session });
			expect(Buffer.from(payload).toString()).toBe("bytes");
		} finally {
			await client.request("close", { handle }, { session });
		}
		await expect(client.request("pread", { handle, length: 1 }, { session })).rejects.toMatchObject({
			code: "EBADF",
		});
	});

	it("pages directories and preserves undecodable names as raw bytes", async () => {
		writeFileSync(join(cwd, "ok"), "");
		writeFileSync(Buffer.concat([Buffer.from(`${cwd}/`), Buffer.from([255])]), "");
		const {
			json: { handle },
		} = await client.request("opendir", { path: cwd });
		const pages = [];
		try {
			for (let i = 0; i < 3; i++) {
				const { json } = await client.request("readdir", { handle, max: 1 });
				pages.push(json.entries);
				if (json.done) break;
			}
		} finally {
			await client.request("close", { handle });
		}
		expect(pages.flat()).toHaveLength(2);
		expect(pages).toContainEqual([expect.objectContaining({ name: "ok" })]);
		expect(pages).toContainEqual([expect.objectContaining({ name: "�", raw: [255] })]);
	});

	it("lists in depth-first order, respecting Git exclusions, links and truncation", async () => {
		mkdirSync(join(cwd, ".git"));
		writeFileSync(join(cwd, ".gitignore"), "ignored\n");
		writeFileSync(join(cwd, "ignored"), "");
		mkdirSync(join(cwd, "dir"));
		writeFileSync(join(cwd, "dir/file"), "");
		symlinkSync("dir", join(cwd, "link"));
		const args = { path: cwd, hidden: false };
		const { payload, json } = await client.request("listFiles", args);
		expect(Buffer.from(payload).toString()).toBe("ddir\0fdir/file\0llink\0");
		expect(json).toMatchObject({ count: 3, truncated: false });
		for (const limit of [{ maxEntries: 1 }, { maxBytes: 5 }]) {
			const reply = await client.request("listFiles", { ...args, ...limit });
			expect(reply.json).toMatchObject({ count: 1, truncated: true });
		}
		await expect(client.request("listFiles", { path: join(cwd, "missing") })).rejects.toMatchObject({
			code: "ENOENT",
		});
	});

	it.each(["native", "polling"])("reports recursive edits after %s coverage and stops on cancel", async (mode) => {
		const stop = new AbortController();
		const path = join(cwd, "nested/file");
		mkdirSync(join(cwd, "nested"));
		const changes: unknown[] = [];
		const targets = [{ path: cwd, recursive: true, exclude: { hidden: true, names: [] } }];
		await client.request(
			"watch",
			{ targets, mode, pollIntervalMs: 50 },
			{
				signal: AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]),
				onEvent(event) {
					if (event.kind === "ready") writeFileSync(path, "new");
					if (event.kind === "change") {
						changes.push(event.paths);
						stop.abort();
					}
				},
			},
		);
		expect(changes.flat()).toContain(path);
	});

	it.each(["native", "polling"])(
		"keeps %s coverage across replacement, rename and removal",
		async (mode) => {
			const stop = new AbortController();
			const root = join(cwd, "new", "root");
			const path = join(root, "sub", "file");
			const hidden = join(root, ".draft");
			const steps: Array<() => void> = [
				() => {
					mkdirSync(join(root, "sub"), { recursive: true });
					writeFileSync(path, "created");
				},
				() => {
					writeFileSync(hidden, "replacement");
					renameSync(hidden, path);
				},
				() => rmSync(path),
				() => {
					renameSync(root, join(cwd, "old"));
					mkdirSync(join(root, "sub"), { recursive: true });
					writeFileSync(path, "back");
				},
				() => writeFileSync(path, "updated"),
			];
			const changes: unknown[] = [];
			const targets = [false, true].map((recursive) => ({
				path: root,
				recursive,
				exclude: { hidden: true, names: [] },
			}));
			await client.request(
				"watch",
				{ targets, mode, pollIntervalMs: 50 },
				{
					signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
					onEvent(event) {
						if (event.kind === "change" && Array.isArray(event.paths)) {
							changes.push(...event.paths);
							if (!event.paths.includes(path)) return;
						} else if (event.kind !== "ready") return;
						const next = steps.shift();
						if (next) next();
						else stop.abort();
					},
				},
			);
			expect(stop.signal.aborted).toBe(true);
			expect(changes).not.toContain(hidden);
		},
		8000,
	);
});

describe("local commands", () => {
	it("accounts for skipped output and preserves the tail of a windowed command", async () => {
		const window = { maxBytes: 200, maxLines: 5, minIntervalMs: 100, bytesPerSecond: 1_000_000 };
		const lines = Array.from({ length: 2000 }, (_, index) => `line-${index}\n`);
		let bytes = 0;
		let newlines = 0;
		let tail = "";
		const { json } = await client.request(
			"exec",
			{ argv: ["seq", "-f", "line-%.0f", "0", "1999"], cwd, inheritEnv: true, window },
			{
				onEvent({ skipped }, payload) {
					if (skipped !== undefined) {
						if (
							!skipped ||
							typeof skipped !== "object" ||
							!("bytes" in skipped) ||
							typeof skipped.bytes !== "number" ||
							!("newlines" in skipped) ||
							typeof skipped.newlines !== "number"
						) {
							throw new Error("Malformed skipped-output counters");
						}
						bytes += skipped.bytes;
						newlines += skipped.newlines;
						tail = "";
					}
					const text = Buffer.from(payload).toString();
					bytes += payload.length;
					newlines += text.split("\n").length - 1;
					tail += text;
				},
			},
		);
		expect(json.exitCode).toBe(0);
		expect(bytes).toBe(lines.join("").length);
		expect(newlines).toBe(lines.length);
		expect(tail.endsWith(lines.slice(-window.maxLines).join(""))).toBe(true);
	});

	it("passes argv literally and reports spawn errors independently of command failures", async () => {
		const output: string[] = [];
		const args = { cwd, inheritEnv: true };
		const argv = ["sh", "-c", 'printf "%s:%s" "$PWD" "$1"; exit 7', "_", "$HOME a b"];
		const { json } = await client.request(
			"exec",
			{ ...args, argv },
			{
				onEvent(_, bytes) {
					output.push(Buffer.from(bytes).toString());
				},
			},
		);
		expect(output.join("")).toBe(`${cwd}:$HOME a b`);
		expect(json.exitCode).toBe(7);
		for (const invalid of [[], [join(cwd, "absent")]]) {
			await expect(client.request("exec", { ...args, argv: invalid })).rejects.toMatchObject({
				code: "spawn_error",
			});
		}
	});

	it("keeps Bash streams separate from the exit status", async () => {
		const streams = new Map<unknown, string>();
		const command = "printf out; printf err >&2; exit 3";
		const { json } = await client.request(
			"exec",
			{ command, cwd, inheritEnv: true },
			{
				onEvent({ stream }, bytes) {
					streams.set(stream, (streams.get(stream) ?? "") + Buffer.from(bytes).toString());
				},
			},
		);
		expect(json.exitCode).toBe(3);
		expect(streams.get("stdout")).toBe("out");
		expect(streams.get("stderr")).toBe("err");
	});

	it("distinguishes deadline from cancellation after partial output", async () => {
		const args = { argv: ["sh", "-c", "printf ready; sleep 10"], cwd, inheritEnv: true };
		await expect(client.request("exec", { ...args, timeoutMs: 100 })).rejects.toMatchObject({ code: "timeout" });
		const stop = new AbortController();
		const output: string[] = [];
		await expect(
			client.request("exec", args, {
				signal: stop.signal,
				onEvent(_, bytes) {
					output.push(Buffer.from(bytes).toString());
					stop.abort();
				},
			}),
		).rejects.toMatchObject({ code: "aborted" });
		expect(output.join("")).toBe("ready");
	});
});
