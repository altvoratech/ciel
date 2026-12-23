import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { TSchema } from "typebox";
import { getPackageDir } from "../../config.ts";
import { execCommand } from "../execution/exec.ts";
import type { ToolDefinition } from "../extensions/types.ts";

// Only the checkout's own binary can supply built-in readers. Go policy
// independently authorizes each name in read-only modes.
export const goReaderNames: readonly string[] = ["ciel_history", "ciel_metrics"];

export function loadGoReaders(): ToolDefinition[] {
	if (process.env.CIEL_GO_READERS !== "1") return [];
	const binary = resolve(getPackageDir(), "../../bin/ciel-readers");
	try {
		const manifest: unknown = JSON.parse(
			execFileSync(binary, ["--manifest"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] }),
		);
		return parseReaders(manifest, binary);
	} catch {
		process.stderr.write(
			"Ciel: Leitores Go indisponíveis. Confira bin/ciel-readers --manifest e recompile com npm run build:offline.\n",
		);
		return [];
	}
}

function parseReaders(manifest: unknown, binary: string): ToolDefinition[] {
	if (!Array.isArray(manifest) || manifest.length !== goReaderNames.length)
		throw new Error("Invalid Ciel reader manifest");
	const names = new Set<string>();
	return manifest.map((entry: unknown): ToolDefinition => {
		if (
			!entry ||
			typeof entry !== "object" ||
			!("name" in entry) ||
			typeof entry.name !== "string" ||
			!goReaderNames.includes(entry.name) ||
			names.has(entry.name) ||
			!("description" in entry) ||
			typeof entry.description !== "string" ||
			!entry.description.trim() ||
			!("parameters" in entry) ||
			!entry.parameters ||
			typeof entry.parameters !== "object" ||
			!("type" in entry.parameters) ||
			entry.parameters.type !== "object"
		)
			throw new Error("Invalid Ciel reader definition");
		const { name, description, parameters } = entry;
		names.add(name);
		return {
			name,
			label: name,
			description,
			parameters: parameters as TSchema,
			async execute(_id, args, signal, _update, ctx) {
				signal?.throwIfAborted();
				const dir = ctx.sessionManager.getSessionDir();
				if (!dir) throw new Error("No persistent session directory");
				const result = await execCommand(binary, [name, resolve(dir), JSON.stringify(args)], ctx.cwd, {
					signal,
					timeout: 30000,
					maxBuffer: 65536,
				});
				signal?.throwIfAborted();
				if (result.truncated) throw new Error(`${name}: output limit exceeded`);
				if (result.code !== 0 || result.killed) throw new Error(result.stderr.trim() || `${name} failed`);
				return { content: [{ type: "text", text: result.stdout.trim() }], details: undefined };
			},
		};
	});
}
