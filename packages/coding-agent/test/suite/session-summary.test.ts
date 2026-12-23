import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { SESSION_SUMMARY } from "../../src/core/compaction/session-summary.ts";
import type { ExtensionUIContext } from "../../src/core/extensions/types.ts";
import type { SessionManager } from "../../src/core/session/session-manager.ts";
import { KeybindingsManager } from "../../src/core/terminal/keybindings.ts";
import compactionExtension from "../../src/extensions/compaction.ts";
import sessionSummaryExtension from "../../src/extensions/session-summary.ts";
import { createInteractiveTui } from "../../src/modes/interactive/interactive-mode.ts";
import { getThemeByName, initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext, getMessageText, type Harness } from "./harness.ts";

const harnesses: Harness[] = [];
beforeAll(() => initTheme("ciel"));
afterEach(() => {
	for (const h of harnesses.splice(0)) h.cleanup();
});

async function setup(sessionManager?: SessionManager) {
	const h = await createHarness({
		sessionManager,
		models: [{ id: "chat" }, { id: "other" }],
		settings: { retry: { enabled: false } },
		extensionFactories: [sessionSummaryExtension, compactionExtension],
	});
	harnesses.push(h);
	const tui = createInteractiveTui({
		tuiMode: "regular",
		showHardwareCursor: false,
		logDirectory: h.tempDir,
		terminal: new VirtualTerminal(72, 16),
	});
	const keys = new KeybindingsManager({ "tui.select.pageDown": "j", "tui.select.cancel": "q" });
	const screens: string[] = [];
	const notify = vi.fn();
	const editor = vi.fn();
	const confirm = vi.fn();
	const controls = { cancel: false };
	const custom: ExtensionUIContext["custom"] = (factory) =>
		new Promise((resolve, reject) => {
			Promise.resolve(factory(tui, getThemeByName("ciel")!, keys, resolve))
				.then((view) => {
					const render = () => stripTerminalSequences(view.render(72).join("\n"));
					const first = render();
					if (first.includes("Summarizing this branch")) {
						if (controls.cancel) view.handleInput?.("\x1b");
					} else {
						expect(view.capturesViewportInput).toBe(true);
						screens.push(first);
						view.handleInput?.("j");
						screens.push(render());
						view.handleInput?.("q");
					}
					view.dispose?.();
				})
				.catch(reject);
		});
	await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ custom, notify, editor, confirm }) });
	const user = (content: string) => h.sessionManager.appendMessage({ role: "user", content, timestamp: Date.now() });
	const saved = () =>
		h.sessionManager.getBranch().filter((e) => e.type === "custom" && e.customType === SESSION_SUMMARY);
	return { h, user, saved, notify, screens, controls, editor, confirm };
}

it("offers partial completions but lets Enter submit an exact argument", async () => {
	const { h } = await setup();
	const complete = h.session.extensionRunner.getCommand("summarize")!.getArgumentCompletions!;
	expect(await complete("s")).toMatchObject([{ value: "show" }, { value: "status" }]);
	for (const action of ["show", "status", "inject"]) expect(await complete(action)).toEqual([]);
});

it("summarizes even a short branch, opens Markdown at the top and leaves the active context untouched", async () => {
	const { h, user, saved, notify, screens, editor, confirm } = await setup();
	user("Latest question");
	h.sessionManager.appendMessage(fauxAssistantMessage("Latest answer"));
	const before = h.sessionManager.buildSessionContext();
	h.session.extensionRunner.setFlagValue("compaction-model", `${h.getModel().provider}/other`);
	const markdown = `## Objective\n\n${Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n")}`;
	let prompt = "";
	let model = "";
	h.setResponses([
		(context, _opts, _state, target) => {
			model = target.id;
			prompt = getMessageText(context.messages.at(-1));
			return fauxAssistantMessage(markdown);
		},
		fauxAssistantMessage("unused"),
	]);
	await h.session.prompt("/summarize keep decisions");
	expect(model).toBe("chat");
	expect(prompt).toContain("Latest question");
	expect(prompt).toContain("Latest answer");
	expect(prompt).toContain("Never turn suggestions into tasks");
	expect(prompt).toContain("keep decisions");
	expect(screens[0]).toContain("Objective");
	expect(screens[0]).not.toMatch(/##|line 15/);
	expect(screens[1]).toContain("line 15");
	expect(saved()).toMatchObject([{ data: markdown }]);
	expect(h.sessionManager.getBranch().filter((e) => e.type === "usage")).toMatchObject([
		{ kind: "session_summary", model: "chat" },
	]);
	expect(h.sessionManager.buildSessionContext()).toEqual(before);
	expect(h.sessionManager.getBranch().some((e) => e.type === "compaction")).toBe(false);
	expect(editor).not.toHaveBeenCalled();
	expect(confirm).not.toHaveBeenCalled();
	await h.session.prompt("/summarize status");
	expect(notify).toHaveBeenCalledWith("Session summary: current", "info");
	await h.session.prompt("/summarize");
	await h.session.prompt("/summarize show");
	expect(screens[4]).toBe(screens[0]);
	expect(h.getPendingResponseCount()).toBe(1);
});

it("updates only the new part after resume, including actual tasks, and ignores sibling histories", async () => {
	const first = await setup();
	const ancestor = first.user("source not to repeat");
	first.h.setResponses([fauxAssistantMessage("First memory")]);
	await first.h.session.prompt("/summarize");
	const { h, user, notify, screens } = await setup(first.h.sessionManager);
	await h.session.prompt("/summarize show");
	expect(screens[0]).toContain("First memory");
	user("Verify current state");
	h.sessionManager.appendMessage({
		role: "toolResult",
		toolCallId: "tasks",
		toolName: "tasklist",
		isError: false,
		content: [{ type: "text", text: "old count" }],
		details: { tasks: [{ content: "Validate", status: "completed" }] },
		timestamp: Date.now(),
	});
	await h.session.prompt("/summarize status");
	expect(notify).toHaveBeenCalledWith("Session summary: outdated", "info");
	await h.session.prompt("/summarize show");
	expect(screens[2]).toContain("outdated");
	const prompts: string[] = [];
	h.setResponses(
		["Second memory", "Other memory"].map((text) => (context) => {
			prompts.push(getMessageText(context.messages.at(-1)));
			return fauxAssistantMessage(text);
		}),
	);
	await h.session.prompt("/summarize");
	expect(prompts[0]).toContain("First memory");
	expect(prompts[0]).toContain("Verify current state");
	expect(prompts[0]).toContain("completed: Validate");
	expect(prompts[0]).not.toContain("source not to repeat");
	const leaf = h.sessionManager.getLeafId()!;
	h.sessionManager.branch(ancestor);
	user("Alternative");
	await h.session.prompt("/summarize status");
	expect(notify).toHaveBeenCalledWith("Session summary: missing", "info");
	await h.session.prompt("/summarize");
	expect(prompts[1]).toContain("Alternative");
	expect(prompts[1]).not.toMatch(/First memory|Second memory|Validate/);
	h.sessionManager.branch(leaf);
	await h.session.prompt("/summarize show");
	expect(screens.at(-1)).toContain("Second memory");
});

it("uses the latest projection after compaction or an edit without replaying file inventories or omitted text", async () => {
	const { h, user, notify } = await setup();
	user("obsolete raw history");
	const kept = user("kept question");
	h.sessionManager.appendCompaction("Decision\n\n<modified-files>\nold.ts\n</modified-files>", kept, 400, {
		modifiedFiles: ["old.ts"],
		readFiles: [],
	});
	user("latest");
	const prompts: string[] = [];
	h.setResponses(
		["memory with stale wording", "clean"].map((text) => (context) => {
			prompts.push(getMessageText(context.messages.at(-1)));
			return fauxAssistantMessage(text);
		}),
	);
	await h.session.prompt("/summarize");
	expect(prompts[0]).toContain("Decision");
	expect(prompts[0]).toContain("kept question");
	expect(prompts[0]).toContain("latest");
	expect(prompts[0]).not.toMatch(/obsolete raw history|old\.ts|modified-files/);
	h.sessionManager.appendContextEdit(kept, { content: "edited question" });
	await h.session.prompt("/summarize inject");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("No summary"), "warning");
	await h.session.prompt("/summarize");
	expect(prompts[1]).toContain("edited question");
	expect(prompts[1]).not.toMatch(/kept question|stale wording/);
});

it("injects only into the next user run, including its tool continuation, never into saved messages", async () => {
	const { h, user, notify } = await setup();
	user("initial");
	const inputs: string[][] = [];
	h.setResponses([
		fauxAssistantMessage("unique memory"),
		...[
			fauxAssistantMessage(fauxToolCall("tasklist", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("answer"),
			fauxAssistantMessage("later answer"),
		].map((response) => (context: TranscriptContext) => {
			inputs.push(context.messages.map(getMessageText));
			return response;
		}),
	]);
	await h.session.prompt("/summarize");
	await h.session.prompt("/summarize inject");
	await h.session.prompt("/summarize status");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("queued"), "info");
	await h.session.prompt("next");
	await h.session.prompt("later");
	expect(inputs).toHaveLength(3);
	for (const messages of inputs.slice(0, 2))
		expect(messages.filter((m) => m.includes("unique memory"))).toHaveLength(1);
	expect(inputs[2].join("\n")).not.toContain("unique memory");
	expect(h.sessionManager.buildSessionContext().messages.map(getMessageText).join("\n")).not.toContain(
		"unique memory",
	);
});

it("does not carry a summary into a follow-up queued before the first request settles", async () => {
	const { h, user } = await setup();
	user("source");
	const prompts: string[] = [];
	h.setResponses([
		fauxAssistantMessage("queued memory"),
		async (context) => {
			prompts.push(context.messages.map(getMessageText).join("\n"));
			await h.session.followUp("queued request");
			return fauxAssistantMessage("first reply");
		},
		(context) => {
			prompts.push(context.messages.map(getMessageText).join("\n"));
			return fauxAssistantMessage("second reply");
		},
	]);
	await h.session.prompt("/summarize");
	await h.session.prompt("/summarize inject");
	await h.session.prompt("first request");
	expect(prompts[0]).toContain("queued memory");
	expect(prompts[1]).toContain("queued request");
	expect(prompts[1]).not.toContain("queued memory");
});

it("discards a result when the branch moves while the model is working", async () => {
	const { h, user, saved, notify } = await setup();
	const ancestor = user("start");
	user("current");
	h.setResponses([
		() => {
			h.sessionManager.branch(ancestor);
			return fauxAssistantMessage("out of date");
		},
	]);
	await h.session.prompt("/summarize");
	expect(saved()).toHaveLength(0);
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("branch changed"), "warning");
});

it("does not inject into another branch, even with the same session ID", async () => {
	const { h, user } = await setup();
	const anchor = user("starting point");
	let sent = "";
	h.setResponses([
		fauxAssistantMessage("private to the other branch"),
		(context) => {
			sent = context.messages.map(getMessageText).join("\n");
			return fauxAssistantMessage("ok");
		},
	]);
	await h.session.prompt("/summarize");
	await h.session.prompt("/summarize inject");
	await h.session.navigateTree(anchor);
	await h.session.prompt("new topic");
	expect(sent).toContain("new topic");
	expect(sent).not.toContain("private to the other branch");
});

it("avoids inference for an empty branch and keeps the last complete summary after a failed refresh", async () => {
	const { h, user, notify, saved, controls } = await setup();
	h.setResponses([
		fauxAssistantMessage("ok"),
		fauxAssistantMessage("partial", { stopReason: "length" }),
		fauxAssistantMessage("x".repeat(8200)),
		fauxAssistantMessage("y".repeat(8200)),
		fauxAssistantMessage("cancelled"),
	]);
	for (const command of ["/summarize", "/summarize show", "/summarize inject", "/summarize status"])
		await h.session.prompt(command);
	expect(h.getPendingResponseCount()).toBe(5);
	user("first");
	await h.session.prompt("/summarize");
	user("more");
	await h.session.prompt("/summarize");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("incomplete"), "error");
	await h.session.prompt("/summarize");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("exceeds 8192"), "error");
	controls.cancel = true;
	await h.session.prompt("/summarize");
	expect(saved()).toMatchObject([{ data: "ok" }]);
});
