import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createHarness, type Harness } from "./harness.ts";

let home: string;
let h: Harness;
let manager: SessionManager;
const readers = ["ciel_history", "ciel_metrics"];

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "ciel-go-readers-"));
	vi.stubEnv(ENV_AGENT_DIR, join(home, "agent"));
	vi.stubEnv("CIEL_GO_READERS", "1");
	manager = SessionManager.create(home, join(home, "sessions"));
});
afterEach(async () => {
	await h?.session.flushRunTrace();
	h?.cleanup();
	rmSync(home, { recursive: true, force: true });
});

async function declared() {
	h.setResponses([fauxAssistantMessage("done")]);
	await h.session.prompt("check");
	return getCurrentTools(h.session.messages)
		.map((t) => t.name)
		.filter((name) => readers.includes(name))
		.sort();
}

it("declares both Go readers once in all modes", async () => {
	h = await createHarness({ sessionManager: manager });
	for (const mode of ["build", "analise", "planejamento"]) {
		await h.session.prompt(`/ciel modo ${mode}`);
		expect(await declared()).toEqual(readers);
	}
});

it("adds readers on resume, preserves removals across compaction and reload, and restores the previous branch", async () => {
	vi.stubEnv("CIEL_GO_READERS", undefined);
	h = await createHarness({ sessionManager: manager });
	expect(await declared()).toEqual([]);
	const previous = manager.getLeafId()!;
	await h.session.flushRunTrace();
	h.cleanup();
	vi.stubEnv("CIEL_GO_READERS", "1");
	h = await createHarness({ sessionManager: manager });
	expect(await declared()).toEqual(readers);
	h.session.setActiveToolsByName(h.session.getActiveToolNames().filter((name) => name !== "ciel_metrics"));
	expect(await declared()).toEqual(["ciel_history"]);
	await h.session.reload();
	expect(await declared()).toEqual(["ciel_history"]);
	manager.appendCompaction("summary", null, 10);
	await h.session.flushRunTrace();
	h.cleanup();
	h = await createHarness({ sessionManager: SessionManager.open(manager.getSessionFile()!) });
	expect(h.session.getActiveToolNames()).not.toContain("ciel_metrics");
	await h.session.navigateTree(previous);
	expect(await declared()).toEqual(readers);
});

it.each([{ defaultTools: ["-ciel_metrics"] }, { defaultTools: ["read", "ciel_history"] }])(
	"respects $defaultTools on a recorded branch",
	async (settings) => {
		h = await createHarness({ sessionManager: manager });
		expect(await declared()).toEqual(readers);
		await h.session.flushRunTrace();
		h.cleanup();
		h = await createHarness({ sessionManager: manager, settings });
		expect(await declared()).toEqual(["ciel_history"]);
	},
);

it("does not register readers in memory", async () => {
	h = await createHarness();
	expect(await declared()).toEqual([]);
});

it.each([
	{ options: { initialActiveToolNames: ["read", "bash"] }, expected: [] },
	{ options: { initialActiveToolNames: [] }, expected: [] },
	{ options: { settings: { defaultTools: [] } }, expected: [] },
	{ options: { settings: { defaultTools: ["-ciel_metrics"] } }, expected: ["ciel_history"] },
	{ options: { excludedToolNames: ["ciel_history"] }, expected: ["ciel_metrics"] },
	{ options: { initialActiveToolNames: ["read", ...readers] }, expected: readers },
])("respects explicit tools: $options", async ({ options, expected }) => {
	h = await createHarness({ sessionManager: manager, ...options });
	expect(await declared()).toEqual(expected);
});
