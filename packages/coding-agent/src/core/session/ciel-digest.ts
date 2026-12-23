// Export the exact saved branch selected by the runtime through the local Go CLI.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { APP_NAME, ENV_AGENT_DIR, getAgentDir, getPackageDir } from "../../config.ts";
import { getProjectDataDir } from "./modes/ciel-plans.ts";
import type { ReadonlySessionManager } from "./session-manager.ts";

export async function exportDigest(session: ReadonlySessionManager, args: string): Promise<string> {
	const flags = args.trim().split(/\s+/).filter(Boolean);
	if (flags.length > 0) {
		throw new Error(
			"Uso: /digest — o HTML abre o visualizador do export com a camada digest e os botões de Markdown e JSON.",
		);
	}
	const file = session.getSessionFile();
	const leaf = session.getLeafId();
	if (!file || !leaf || !existsSync(file)) {
		throw new Error("O digest requer uma conversa salva.");
	}
	const name = process.platform === "win32" ? `${APP_NAME}.exe` : APP_NAME;
	const binary = resolve(getPackageDir(), "../../bin", name);
	if (!existsSync(binary)) throw new Error("Compile a CLI do Ciel com npm run build:native para gerar o digest.");
	const agentDir = resolve(getAgentDir());
	const exports = join(getProjectDataDir(session.getCwd(), agentDir), "exports");
	mkdirSync(exports, { recursive: true, mode: 0o700 });
	const { stdout } = await promisify(execFile)(
		binary,
		[
			"digest",
			"--html",
			"--dir",
			exports,
			"--session-dir",
			dirname(resolve(file)),
			"--branch",
			leaf,
			"--",
			session.getSessionId(),
		],
		{
			cwd: session.getCwd(),
			env: { ...process.env, [ENV_AGENT_DIR]: agentDir },
			windowsHide: true,
		},
	);
	return `Digest salvo em: ${stdout.trimEnd()}`;
}
