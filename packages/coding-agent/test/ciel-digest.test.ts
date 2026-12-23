import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { exportDigest } from "../src/core/session/ciel-digest.ts";
import { getProjectDataDir } from "../src/core/session/modes/ciel-plans.ts";
import { SessionManager } from "../src/core/session/session-manager.ts";
import { assistantMsg, userMsg } from "./utilities.ts";

let root: string | undefined;
afterEach(() => {
	if (root) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

it("saves the digest in the private project folder of the profile, not in the working directory", async () => {
	root = mkdtempSync(join(tmpdir(), "ciel-digest-"));
	const cwd = join(root, "project");
	const agentDir = join(root, "agent");
	const packageDir = join(root, "checkout/packages/coding-agent");
	const binDir = join(root, "checkout/bin");
	for (const dir of [cwd, packageDir, binDir]) mkdirSync(dir, { recursive: true });
	// Stands in for the Go CLI: records its arguments and prints the path that it would have written.
	writeFileSync(join(binDir, "ciel"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/args'\necho "$4/digest-1.html"\n`, {
		mode: 0o755,
	});
	vi.stubEnv("CIEL_PACKAGE_DIR", packageDir);
	vi.stubEnv("CIEL_CODING_AGENT_DIR", agentDir);
	const session = SessionManager.create(cwd, join(root, "sessions"));
	session.appendMessage(userMsg("question"));
	session.appendMessage(assistantMsg("answer"));

	const text = await exportDigest(session, "");

	const exports = join(getProjectDataDir(cwd, agentDir), "exports");
	expect(readFileSync(join(root, "args"), "utf8").split("\n").slice(0, 4)).toEqual([
		"digest",
		"--html",
		"--dir",
		exports,
	]);
	expect(text).toBe(`Digest salvo em: ${join(exports, "digest-1.html")}`);
	expect(statSync(exports).mode & 0o777).toBe(0o700);
	expect(readdirSync(cwd)).toEqual([]);
});
