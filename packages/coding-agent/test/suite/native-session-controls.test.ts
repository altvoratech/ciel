// vitest: isolated (the interactive selector uses the process-wide theme)
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { KeybindingsManager } from "../../src/core/terminal/keybindings.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName, initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getMessageText, type Harness } from "./harness.ts";

let h: Harness;
let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-controls-"));
	vi.stubEnv(ENV_AGENT_DIR, join(home, "agent"));
	vi.stubEnv("HOME", home);
	initTheme("ciel");
});
afterEach(async () => {
	await h?.session.flushRunTrace();
	h?.cleanup();
	rmSync(home, { recursive: true, force: true });
});

function selector(query: string) {
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(80, 24),
	});
	return createTestUiContext({
		custom: async (factory) =>
			new Promise((resolve, reject) => {
				Promise.resolve(factory(tui, getThemeByName("ciel")!, new KeybindingsManager(), resolve))
					.then((view) => {
						for (const key of query) view.handleInput?.(key);
						const screen = stripTerminalSequences(view.render(80).join("\n"));
						expect(screen).toContain("Branch tools");
						expect(screen).toContain(query);
						view.handleInput?.("\r");
						view.handleInput?.("\x1b");
					})
					.catch(reject);
			}),
	});
}

it.each(["bash", "ls"])(
	"applies /tools for %s immediately and restores choices on reload, cold resume and branch navigation",
	async (name) => {
		const manager = SessionManager.create(home, join(home, "sessions"));
		h = await createHarness({ sessionManager: manager });
		await h.session.bindExtensions({ mode: "tui", uiContext: selector(name) });
		h.setResponses([fauxAssistantMessage("initial")]);
		await h.session.prompt("begin");
		const previous = manager.getLeafId()!;
		expect(h.session.getActiveToolNames()).toContain(name);
		await h.session.prompt("/tools");
		expect(h.session.getActiveToolNames()).not.toContain(name);
		await h.session.reload();
		expect(h.session.getActiveToolNames()).not.toContain(name);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
		await h.session.bindExtensions({ mode: "tui", uiContext: selector(name) });
		expect(h.session.getActiveToolNames()).not.toContain(name);
		h.setResponses([fauxAssistantMessage("new")]);
		await h.session.prompt("after selection");
		expect(getCurrentTools(h.session.messages).map((t) => t.name)).not.toContain(name);
		await h.session.navigateTree(previous);
		expect(h.session.getActiveToolNames()).toContain(name);
	},
);

it("enables a model-only tool, respects exclusions and lists tools without calling a model over RPC", async () => {
	h = await createHarness({ excludedToolNames: ["write"] });
	await h.session.bindExtensions({ mode: "tui", uiContext: selector("reload_runtime") });
	await h.session.prompt("/tools");
	expect(h.session.getActiveToolNames()).toContain("reload_runtime");
	expect(h.session.getCallableToolNames()).not.toContain("reload_runtime");
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await h.session.prompt("/tools");
	const list = h.eventsOfType("ciel_status").at(-1)?.text;
	expect(list).toContain("[x] reload_runtime");
	expect(list).not.toContain("write");
	expect(h.session.messages).toEqual([]);
});

it.each([true, false])("handles pending Git conflicts at most once per request (consent %s)", async (consent) => {
	vi.stubEnv("CIEL_GIT_MERGE_AND_RESOLVE", "1");
	h = await createHarness({ initialActiveToolNames: ["bash", "read"] });
	h.settingsManager.setProjectTrusted(true);
	const git = (args: string[], input?: string) =>
		execFileSync("git", args, { cwd: h.tempDir, encoding: "utf8", input }).trim();
	git(["init", "-q"]);
	const ours = git(["hash-object", "-w", "--stdin"], "one\n");
	const theirs = git(["hash-object", "-w", "--stdin"], "two\n");
	git(["update-index", "--index-info"], `100644 ${ours} 2\tfile name\n100644 ${theirs} 3\tfile name\n`);
	writeFileSync(join(h.tempDir, ".git", "MERGE_HEAD"), `${theirs}\n`);
	writeFileSync(join(h.tempDir, "file name"), "<<<<<<< HEAD\none\n=======\ntwo\n>>>>>>> other\n");
	const confirm = vi.fn(async () => consent);
	await h.session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ confirm }) });
	h.setResponses([fauxAssistantMessage("initial"), fauxAssistantMessage("reviewed")]);
	await h.session.prompt("go");
	expect(confirm).toHaveBeenCalledOnce();
	const users = h.session.messages.filter((m) => m.role === "user").map(getMessageText);
	expect(users).toHaveLength(consent ? 2 : 1);
	if (consent) expect(users[1]).toContain('"file name": 1-5 (ours 2, theirs 4)');
	expect(h.session.getLastAssistantText()).toBe(consent ? "reviewed" : "initial");
});
