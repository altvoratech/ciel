// Export the exact saved branch selected by the runtime through the local Go CLI.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { APP_NAME, ENV_AGENT_DIR, getAgentDir, getPackageDir } from "../config.ts";
import type { ReadonlySessionManager } from "./session-manager.ts";

export async function exportDigest(session: ReadonlySessionManager, args: string): Promise<string> {
	const flags = args.trim().split(/\s+/).filter(Boolean);
	const formats = flags.filter((flag) => flag !== "--excerpts");
	if (
		formats.length > 1 ||
		formats.some((flag) => !["--html", "--json", "--markdown"].includes(flag)) ||
		(flags.includes("--markdown") && flags.includes("--excerpts"))
	) {
		throw new Error("Uso: /digest [--html | --json | --markdown] [--excerpts]");
	}
	const file = session.getSessionFile();
	const leaf = session.getLeafId();
	if (!file || !leaf || !existsSync(file)) {
		throw new Error("O digest requer uma conversa salva.");
	}
	const name = process.platform === "win32" ? `${APP_NAME}.exe` : APP_NAME;
	const binary = resolve(getPackageDir(), "../../.artifacts", name);
	if (!existsSync(binary)) throw new Error("Compile a CLI do Ciel com make build para gerar o digest.");
	if (!formats.length) flags.push("--html");
	const { stdout } = await promisify(execFile)(
		binary,
		[
			"digest",
			...flags,
			"--dir",
			".",
			"--session-dir",
			dirname(resolve(file)),
			"--branch",
			leaf,
			"--",
			session.getSessionId(),
		],
		{
			cwd: session.getCwd(),
			env: { ...process.env, [ENV_AGENT_DIR]: resolve(getAgentDir()) },
			windowsHide: true,
		},
	);
	return `Digest salvo em: ${stdout.trimEnd()}`;
}
