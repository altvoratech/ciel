// One generation of the private Go bridge. A handle never crosses generations.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { ENV_AGENT_DIR, getAgentDir, getPackageDir } from "../config.ts";

const maxFrame = 16 << 20;
const lost = "Ciel executor lost. Operation outcome unknown; check state before retrying.";
// A stalled bridge must not hold a tool forever. Map queries stop in Go after two minutes.
const requestTimeoutMs = 150_000;

type Fields = Record<string, unknown>;
type Reply = { json: Fields; payload: Buffer };
type Event = (id: number, frame: Reply) => void;
interface Pending {
	resolve: (frame: Reply) => void;
	reject: (error: Error) => void;
	event?: Event;
}

function frame(kind: number, id: number, fields: Fields, payload?: Buffer): Buffer {
	const json = Buffer.from(JSON.stringify(fields, (_, v: unknown) => (typeof v === "string" ? v.toWellFormed() : v)));
	const size = 9 + json.length + (payload?.length ?? 0);
	if (size > maxFrame) throw new Error("Executor request too large");
	const bytes = Buffer.allocUnsafe(size + 4);
	bytes.writeUInt32BE(size);
	bytes[4] = kind;
	bytes.writeUInt32BE(id, 5);
	bytes.writeUInt32BE(json.length, 9);
	json.copy(bytes, 13);
	payload?.copy(bytes, 13 + json.length);
	return bytes;
}

export class ExecutorConnection {
	private readonly child;
	private next = 1; // Go reserves ID 1 for hello.
	private size = 0;
	private readonly pending = new Map<number, Pending>();
	private readonly binary: string;
	private failure?: string;
	private stderr = "";
	closed = false;

	// Refuse new work under pressure; a handle already opened must still be able to finish and close.
	get busy(): boolean {
		return this.pending.size >= 128 || this.child.stdin.writableLength >= maxFrame;
	}

	constructor(map?: { cwd: string }) {
		this.binary = map ? "ciel-map" : "ciel-executor";
		const name = process.platform === "win32" ? `${this.binary}.exe` : this.binary;
		const child = spawn(resolve(getPackageDir(), "../../.artifacts", name), [], {
			cwd: map?.cwd,
			env: map ? { ...process.env, [ENV_AGENT_DIR]: resolve(getAgentDir()) } : process.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.child = child;
		// Nothing ran when the binary cannot start, so the outcome is known.
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (!child.pid)
				this.failure = `Cannot start ${this.binary} (${error.code ?? error.message}). Run make build-executor.`;
			this.close();
		});
		// "close" waits for stderr, so the diagnostic is complete when pending requests fail.
		child.once("close", () => this.close());
		// A broken pipe usually means the child is exiting; let "close" collect its last stderr lines.
		child.stdin.on("error", () => child.kill());
		child.stdout.on("error", () => child.kill());
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (text: string) => {
			this.stderr = (this.stderr + text).slice(-2000);
		});
		child.stdout.on("readable", () => {
			try {
				while (!this.closed) {
					if (!this.size) {
						const header: Buffer | null = child.stdout.read(4);
						if (!header) return;
						this.size = header.readUInt32BE();
						if (this.size < 9 || this.size > maxFrame) return this.close();
					}
					const body: Buffer | null = child.stdout.read(this.size);
					if (!body) return;
					if (body.length !== this.size) return this.close();
					this.size = 0;
					this.receive(body);
				}
			} catch {
				this.close();
			}
		});
	}

	private receive(body: Buffer): void {
		const kind = body[0];
		const id = body.readUInt32BE(1);
		const end = 9 + body.readUInt32BE(5);
		const pending = this.pending.get(id);
		if (!pending || end > body.length) throw new Error("Invalid executor reply");
		const json: unknown = JSON.parse(body.toString("utf8", 9, end));
		if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Invalid executor JSON");
		const reply = { json: json as Fields, payload: body.subarray(end) };
		if (kind === 4 && pending.event) {
			pending.event(id, reply);
			return;
		}
		if (kind === 2) pending.resolve(reply);
		else if (
			kind === 3 &&
			"code" in json &&
			typeof json.code === "string" &&
			"message" in json &&
			typeof json.message === "string"
		) {
			pending.reject(Object.assign(new Error(json.message), { code: json.code }));
		} else throw new Error("Unexpected executor frame");
		this.pending.delete(id);
	}

	private lostError(): Error {
		const detail = this.stderr.trim();
		return new Error([this.failure ?? lost, detail && `${this.binary}: ${detail}`].filter(Boolean).join("\n"));
	}

	/** `timeoutMs: false` for requests bounded by their caller, such as a process with its own deadline. */
	async request(
		fields: Fields,
		options: { payload?: Buffer; signal?: AbortSignal; event?: Event; timeoutMs?: number | false } = {},
	): Promise<Reply> {
		if (this.closed) throw this.lostError();
		const { signal, event, payload, timeoutMs = requestTimeoutMs } = options;
		if (signal?.aborted) throw new Error("aborted");
		const id = ++this.next;
		const bytes = frame(1, id, fields, payload);
		const result = Promise.withResolvers<Reply>();
		const deadline = timeoutMs === false ? undefined : AbortSignal.timeout(timeoutMs);
		const stop = deadline && signal ? AbortSignal.any([signal, deadline]) : (deadline ?? signal);
		let timer: NodeJS.Timeout | undefined;
		const abort = () => {
			if (!this.pending.has(id)) return;
			this.child.stdin.write(frame(5, id, {}));
			timer = setTimeout(() => this.close(), 2000);
		};
		this.pending.set(id, { ...result, event });
		stop?.addEventListener("abort", abort, { once: true });
		try {
			this.child.stdin.write(bytes);
			return await result.promise;
		} catch (error) {
			if (deadline?.aborted && !signal?.aborted)
				throw new Error(`${this.binary} did not answer ${String(fields.op ?? fields.action)} in time. ${lost}`, {
					cause: error,
				});
			throw error;
		} finally {
			clearTimeout(timer);
			stop?.removeEventListener("abort", abort);
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.child.stdin.destroy();
		this.child.kill();
		const error = this.lostError();
		for (const p of this.pending.values()) p.reject(error);
		this.pending.clear();
	}
}
