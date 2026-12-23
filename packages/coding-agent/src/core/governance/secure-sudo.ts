// Password input belongs exclusively to sudo's local askpass helper.
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { Type } from "typebox";
import type { Executor } from "../execution/executor.ts";
import type { ExtensionUIContext, ToolDefinition } from "../extensions/index.ts";
import { DEFAULT_MAX_BYTES, truncateHead } from "../tools/truncate.ts";
import type { Governance } from "./governance.ts";

const schema = Type.Object(
	{
		executable: Type.String({ description: "Absolute executable path. Never include credentials." }),
		args: Type.Array(Type.String(), { maxItems: 64 }),
		timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 1800 })),
	},
	{ additionalProperties: false },
);

// Both executables and their parent directories must be controlled by root.
async function trustedPath(path: string): Promise<string> {
	if (!isAbsolute(path)) throw new Error("Expected an absolute system path");
	const target = await realpath(path);
	for (let p = target; ; p = dirname(p)) {
		const info = await stat(p);
		if (info.uid !== 0 || (info.mode & 0o022) !== 0 || (p === target && (!info.isFile() || !(info.mode & 0o111))))
			throw new Error("Expected a protected system executable");
		if (p === dirname(p)) break;
	}
	return target;
}

export function secureSudo(executor: Executor, governance: Governance, localUI: () => ExtensionUIContext | undefined) {
	return {
		name: "secure_sudo",
		label: "secure_sudo",
		promptSnippet:
			"Call directly with an absolute executable and args. Requires local approval; never pass credentials",
		parameters: schema,
		defaultActive: false,
		exposure: "model-only",
		executionMode: "sequential",
		description:
			"Run one non-interactive system program as root with local approval. Never pass passwords or secrets.",
		async execute(toolCallId, input, signal, _update, ctx) {
			const ui = localUI();
			if (!ui || process.platform === "win32" || !ctx.isProjectTrusted())
				throw new Error("Requires a trusted project and local terminal.");
			const helper = process.env.SUDO_ASKPASS;
			if (!helper) throw new Error("Local SUDO_ASKPASS is required.");
			const args = [...input.args];
			const timeout = input.timeout ?? 300;
			const executable = await trustedPath(input.executable);
			const askpass = await trustedPath(helper);
			const cwd = ctx.cwd;
			const fields = [cwd, executable, ...args];
			if (
				JSON.stringify(fields).length > 512 ||
				fields.some((s) => !s.isWellFormed() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s))
			)
				throw new Error("Command is not suitable for local review.");
			const reason = await governance.check(
				{ tool: "secure_sudo", toolCallId, cwd, input, program: { executable, args, timeout } },
				ui,
				signal,
			);
			if (reason) throw new Error(reason);
			signal?.throwIfAborted();
			if (!ctx.isProjectTrusted() || localUI() !== ui) throw new Error("Local approval context changed.");
			const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", SUDO_ASKPASS: askpass };
			for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "LANG"])
				env[key] = process.env[key];
			const deadline = AbortSignal.timeout(timeout * 1000);
			const output: Buffer[] = [];
			let size = 0;
			const code = await executor
				.run(
					["/usr/bin/sudo", "-k", "-A", "--", executable, ...args],
					cwd,
					env,
					(data) => {
						size += data.length;
						if (size <= DEFAULT_MAX_BYTES) output.push(data);
					},
					signal ? AbortSignal.any([signal, deadline]) : deadline,
				)
				.catch(() => {
					throw new Error("Privileged operation interrupted. Check its state before retrying.");
				});
			const result = truncateHead(Buffer.concat(output).toString());
			const text =
				size > DEFAULT_MAX_BYTES || result.truncated ? "Output omitted (limit exceeded)." : result.content;
			return {
				content: [{ type: "text", text: `${text}\nExit code: ${code}` }],
				isError: code !== 0,
				details: undefined,
			};
		},
	} satisfies ToolDefinition<typeof schema, undefined>;
}
