import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { Governance } from "../../src/core/governance/governance.ts";
import { CielPreferences } from "../../src/core/session/modes/ciel-mode.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { approvalAnswer } from "../../src/modes/rpc/rpc-mode.ts";
import { createHarness, createTestUiContext, getToolResult } from "./harness.ts";

let home: string;
let cwd: string;
let file: string;
let manager: SessionManager;
let gate: Governance;
function open(sm: SessionManager) {
	gate?.close();
	manager = sm;
	gate = new Governance(sm, new CielPreferences(), cwd, (type, data) => sm.appendCustomEntry(type, data));
}
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-branch-"));
	cwd = join(home, "project");
	mkdirSync(cwd);
	vi.stubEnv(ENV_AGENT_DIR, join(home, "profile"));
	mkdirSync(join(home, "external", ".git"), { recursive: true });
	file = join(home, "external", "files", "one");
	open(SessionManager.create(cwd, join(home, "sessions")));
	manager.appendMessage({ role: "user", content: "test", timestamp: Date.now() });
});
afterEach(() => {
	gate.close();
	rmSync(home, { recursive: true, force: true });
});
function check(select?: () => Promise<string | undefined>, tool = "write", path = file) {
	return gate.check(
		{ tool, toolCallId: "test", builtin: true, cwd, input: { path } },
		select ? createTestUiContext({ select }) : undefined,
	);
}
it("applies the grant to native write and edit and stops after the slash command", async () => {
	const h = await createHarness({ sessionManager: manager });
	const select = vi.fn().mockResolvedValueOnce("grant").mockResolvedValue("refuse");
	const invoke = async (name: string, input: Parameters<typeof fauxToolCall>[1]) => {
		h.setResponses([
			fauxAssistantMessage([fauxToolCall(name, input)], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await h.session.prompt("go");
		return getToolResult(h, name);
	};
	try {
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ select }) });
		expect((await invoke("write", { path: file, content: "original" })).isError).toBe(false);
		expect((await invoke("edit", { path: file, edits: [{ oldText: "original", newText: "updated" }] })).isError).toBe(
			false,
		);
		expect(select).toHaveBeenCalledTimes(1);
		await h.session.prompt("/revoke all");
		expect((await invoke("write", { path: file, content: "forbidden" })).isError).toBe(true);
		expect(readFileSync(file, "utf8")).toBe("updated");
		expect(select).toHaveBeenCalledTimes(2);
	} finally {
		await h.session.flushRunTrace();
		h.cleanup();
	}
});

it("keeps one-shot RPC clients compatible and refuses invalid replies", () => {
	const r = { type: "extension_ui_response", id: "t" } as const;
	for (const decision of ["approve", "refuse"] as const)
		expect(approvalAnswer({ ...r, decision }, home)).toBe(decision);
	expect(approvalAnswer({ ...r, decision: "grant" })).toBeUndefined();
	expect(approvalAnswer({ ...r, decision: "grant" }, home)).toBe("grant");
	expect(approvalAnswer({ ...r, value: "grant" }, home)).toBeUndefined();
	expect(approvalAnswer({ ...r, confirmed: true }, home)).toBeUndefined();
	expect(approvalAnswer({ ...r, cancelled: true, decision: "grant" }, home)).toBeUndefined();
});

it("offers a directory only on eligible calls and serializes concurrent writes", async () => {
	const select = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce("approve").mockResolvedValue("grant");
	expect(await check(select)).toContain("not completed");
	expect(await check(select)).toBeUndefined();
	expect(select.mock.calls[0][1]).toEqual(["refuse", "approve", "grant"]);
	expect(select.mock.calls[0][2].dialog.directory).toBe(join(home, "external", "files"));
	expect(await Promise.all([check(select), check(select)])).toEqual([undefined, undefined]);
	expect(select).toHaveBeenCalledTimes(3);
	open(SessionManager.inMemory(cwd));
	expect(await check(select)).toContain("not completed");
	expect(select.mock.calls[3][1]).toEqual(["refuse", "approve"]);
});

it("lists and revokes one or all grants across restarts without model calls", async () => {
	const h = await createHarness({ sessionManager: manager });
	const statuses: string[] = [];
	const unsubscribe = h.session.subscribe((event) => {
		if (event.type === "ciel_status") statuses.push(event.text);
	});
	try {
		await h.session.prompt("/permissions");
		expect(statuses.pop()).toContain("No active permissions");
		for (const command of ["/revoke", "/revoke todas", "/revoke all extra"]) {
			await h.session.prompt(command);
			expect(statuses.pop()).toBe("Usage: /revoke <id|all>");
		}
	} finally {
		unsubscribe();
		h.cleanup();
	}
	expect(await check(async () => "grant")).toBeUndefined();
	expect(await check()).toBeUndefined();
	const list = await gate.permissions();
	expect(list).toContain("uses: 1");
	const id = list.match(/[a-f0-9]{32}/)![0];
	expect(await gate.permissions(id)).toContain("Permissions revoked: 1");
	const projection = manager.buildSessionProjection();
	expect(projection.messages.map((m) => m.role)).toEqual(["user"]);
	expect(manager.getBranch().filter((entry) => entry.type === "custom")).toMatchObject([
		{ customType: "ciel-decisao", data: { status: "approval-requested" } },
		{ customType: "ciel-aprovacao", data: { status: "granted" } },
		{ customType: "ciel-decisao", data: { status: "reused" } },
		{ customType: "ciel-aprovacao", data: { status: "revoked" } },
	]);
	expect(await check()).toContain("interactive approval");
	open(SessionManager.open(manager.getSessionFile()!));
	expect(await check()).toContain("interactive approval");
	for (const sub of ["one", "two"])
		expect(await check(async () => "grant", "write", join(home, "external", sub, "file"))).toBeUndefined();
	expect(await gate.permissions("all")).toContain("Permissions revoked: 2");
	expect(await gate.permissions()).toContain("No active permissions");
});

it("restores only a private grant from the active ancestry after compaction and restart", async () => {
	const before = manager.getLeafId()!;
	expect(await check(async () => "grant")).toBeUndefined();
	const granted = manager.getLeafId()!;
	manager.appendCompaction("summary", null, 10);
	const session = manager.getSessionFile()!;
	open(SessionManager.open(session));
	expect(await check(undefined, "edit", join(file, "child"))).toBeUndefined();
	manager.branch(before);
	gate.changeBranch();
	expect(await check()).toContain("interactive approval");
	manager.branch(granted);
	gate.changeBranch();
	expect(await check()).toBeUndefined();
	const copy = join(home, "copy.jsonl");
	copyFileSync(session, copy);
	open(SessionManager.open(copy));
	expect(await check()).toContain("interactive approval");
	manager.appendCustomEntry("ciel-aprovacao", { status: "granted", grantId: "a".repeat(32), directory: home });
	expect(await check()).toContain("interactive approval");
});
