import { fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionUIContext } from "../../src/core/extensions/types.ts";
import type { CompactionEntry } from "../../src/core/session/session-manager.ts";
import compactionExtension from "../../src/extensions/compaction.ts";
import { createHarness, createTestUiContext, getMessageText, type Harness } from "./harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	for (const h of harnesses.splice(0)) h.cleanup();
});

async function setup() {
	const h = await createHarness({
		models: [{ id: "primary" }, { id: "small/chat" }],
		settings: { compaction: { keepRecentTokens: 1 }, retry: { enabled: false } },
		extensionFactories: [compactionExtension],
	});
	harnesses.push(h);
	return h;
}

function user(h: Harness, content: string) {
	return h.sessionManager.appendMessage({ role: "user", content, timestamp: Date.now() });
}

function tool(h: Harness, call: ToolCall, isError = false) {
	h.sessionManager.appendMessage(fauxAssistantMessage(call, { stopReason: "toolUse" }));
	h.sessionManager.appendMessage({
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		isError,
		content: [{ type: "text", text: isError ? "denied" : "ok" }],
		timestamp: Date.now(),
	});
}

function saved(h: Harness): CompactionEntry[] {
	return h.sessionManager.getBranch().filter((entry) => entry.type === "compaction");
}

describe("Ciel compaction", () => {
	it("uses the active request and successful operations, not old inventories, failed or pending edits", async () => {
		const h = await setup();
		const kept = user(h, "current request");
		h.sessionManager.appendCompaction("Prior decision\n\n<modified-files>\nold.ts\n</modified-files>", kept, 500, {
			readFiles: [],
			modifiedFiles: ["old.ts"],
		});
		tool(h, fauxToolCall("edit", { path: "denied.ts" }), true);
		tool(h, fauxToolCall("read", { path: "both.ts" }));
		tool(h, fauxToolCall("edit", { path: "both.ts" }));
		const script = fauxToolCall("codemode", {});
		h.sessionManager.appendMessage(fauxAssistantMessage(script));
		h.sessionManager.appendMessage({
			role: "toolResult",
			toolCallId: script.id,
			toolName: script.name,
			content: [],
			isError: true,
			timestamp: Date.now(),
			nestedCalls: {
				complete: false,
				calls: [
					{ id: "1", name: "write", status: "ok", arguments: { path: "nested.ts" } },
					{ id: "2", name: "read", status: "error", arguments: { path: "missing.ts" } },
					{ id: "3", name: "edit", status: "unfinished", arguments: { path: "pending.ts" } },
				],
			},
		});
		h.sessionManager.appendMessage(fauxAssistantMessage(fauxToolCall("edit", { path: "no-result.ts" })));
		const recent = user(h, "do not summarize");
		let prompt = "";
		h.setResponses([
			(context) => {
				prompt = getMessageText(context.messages.at(-1));
				return fauxAssistantMessage("New checkpoint");
			},
		]);
		const result = await h.session.compact("keep the verification");
		expect(prompt).toContain("Prior decision");
		expect(prompt).toContain("current request");
		expect(prompt).toContain("Additional focus: keep the verification");
		expect(prompt).toContain("Never turn suggestions into tasks");
		expect(prompt).toContain("[Tool error: edit]: denied");
		expect(prompt).not.toMatch(/old\.ts|do not summarize|PRESERVE all/);
		expect(result.firstKeptEntryId).toBe(recent);
		expect(result.details).toEqual({ readFiles: [], modifiedFiles: ["nested.ts", "both.ts"] });
		expect(result.summary).not.toMatch(/denied|old\.ts|missing|pending|no-result/);
		expect(result.summary.match(/both\.ts/g)).toHaveLength(1);
	});

	it("bounds whole file lists and never appends a second inventory when splitting a turn", async () => {
		const h = await setup();
		user(h, "first");
		for (let i = 0; i < 20; i++) {
			tool(h, fauxToolCall("read", { path: `read-${i}.ts` }));
			tool(h, fauxToolCall("write", { path: `write-${i}.ts` }));
		}
		tool(h, fauxToolCall("edit", { path: "latest-change.ts" }));
		tool(h, fauxToolCall("read", { path: "read-0.ts" }));
		user(h, "next");
		h.setResponses([fauxAssistantMessage("First decision"), fauxAssistantMessage("Partial")]);
		const first = await h.session.compact();
		expect(first.summary.match(/write-\d+\.ts/g)).toHaveLength(7);
		expect(first.summary).toContain("latest-change.ts");
		expect(first.summary).toContain("read-0.ts");
		expect(first.summary.match(/read-\d+\.ts/g)).toHaveLength(4);
		expect(first.summary).toContain("write-19.ts");
		expect(first.summary).not.toContain("write-0.ts");
		tool(h, fauxToolCall("edit", { path: "new.ts" }));
		h.sessionManager.appendMessage(fauxAssistantMessage("kept"));
		const second = await h.session.compact();
		expect(second.summary).toContain("First decision");
		expect(second.summary).toContain("Partial");
		expect(second.summary.match(/<modified-files>/g)).toHaveLength(1);
		expect(second.summary).toContain("new.ts");
		expect(second.summary).not.toContain("write-19.ts");
	});

	it("uses the selected model for automatic compaction and a single rewrite, without changing the chat model", async () => {
		const h = await setup();
		const editor = vi.fn(async () => "never");
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ editor }) });
		h.session.extensionRunner.setFlagValue("compaction-model", `${h.getModel().provider}/small/chat`);
		h.session.extensionRunner.setFlagValue("compaction-limit", "1024");
		user(h, "begin");
		tool(h, fauxToolCall("read", { path: "too-long-for-remainder.ts" }));
		user(h, "keep");
		const models: string[] = [];
		const prompts: string[] = [];
		h.setResponses(
			[1100, 1010].map((size) => (context, _options, _state, model) => {
				models.push(model.id);
				prompts.push(getMessageText(context.messages.at(-1)));
				return fauxAssistantMessage("a".repeat(size));
			}),
		);
		const session = h.session as unknown as {
			_runAutoCompaction(reason: "threshold", retry: boolean): Promise<boolean>;
		};
		await session._runAutoCompaction("threshold", false);
		expect(models).toEqual(["small/chat", "small/chat"]);
		expect(prompts[0]).toContain("at most 1024 characters");
		expect(prompts[1]).toContain("a".repeat(1100));
		expect(saved(h)).toHaveLength(1);
		expect(saved(h)[0].summary).toBe("a".repeat(1010));
		// The faux provider counts one output token per four characters, rounded up per response.
		expect(saved(h)[0].usage?.output).toBe(Math.ceil(1100 / 4) + Math.ceil(1010 / 4));
		expect(h.session.model?.id).toBe("primary");
		expect(editor).not.toHaveBeenCalled();
	});

	it("does not persist a partial, empty or still oversized summary", async () => {
		const h = await setup();
		user(h, "begin");
		user(h, "keep");
		h.setResponses([
			fauxAssistantMessage("partial", { stopReason: "length" }),
			fauxAssistantMessage("  "),
			fauxAssistantMessage("a".repeat(8200)),
			fauxAssistantMessage("b".repeat(8200)),
		]);
		await expect(h.session.compact()).rejects.toThrow("incomplete");
		await expect(h.session.compact()).rejects.toThrow("No complete");
		await expect(h.session.compact()).rejects.toThrow("exceeds 8192");
		expect(saved(h)).toHaveLength(0);
	});

	it("reviews one draft, keeps the edited checkpoint on resume, and never submits the command to the chat", async () => {
		const h = await setup();
		user(h, "older");
		const recent = user(h, "recent");
		const editor = vi
			.fn()
			.mockResolvedValueOnce("  ")
			.mockResolvedValueOnce("a".repeat(8193))
			.mockResolvedValueOnce("My checkpoint");
		const confirm = vi.fn(async () => true);
		const notify = vi.fn();
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ editor, confirm, notify }) });
		let prompt = "";
		h.setResponses([
			(context) => {
				prompt = getMessageText(context.messages.at(-1));
				return fauxAssistantMessage("Draft");
			},
		]);
		await h.session.prompt("/compact-review keep decisions");
		expect(prompt).toContain("Additional focus: keep decisions");
		expect(editor.mock.calls[0][1]).toBe("Draft");
		expect(editor).toHaveBeenCalledTimes(3);
		expect(confirm).toHaveBeenCalledOnce();
		expect(saved(h)).toMatchObject([{ summary: "My checkpoint", firstKeptEntryId: recent }]);
		expect(h.sessionManager.getBranch().filter((e) => e.type === "usage")).toHaveLength(0);
		const resumed = h.sessionManager.buildSessionContext();
		expect(resumed.messages.filter((m) => m.role !== "system")).toMatchObject([
			{ role: "compactionSummary", summary: "My checkpoint" },
			{ role: "user", content: "recent" },
		]);
	});

	it("never falls back to an unreviewed summary on a provider or editor failure", async () => {
		const h = await setup();
		user(h, "older");
		user(h, "recent");
		const editor = vi.fn().mockRejectedValue(new Error("Editor failed"));
		const notify = vi.fn();
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ editor, notify }) });
		h.setResponses([
			fauxAssistantMessage("partial", { stopReason: "length" }),
			fauxAssistantMessage("draft"),
			fauxAssistantMessage("unexpected"),
		]);
		await h.session.prompt("/compact-review");
		expect(editor).not.toHaveBeenCalled();
		await h.session.prompt("/compact-review");
		expect(notify).toHaveBeenCalledWith("Editor failed", "error");
		expect(h.sessionManager.getBranch().filter((e) => e.type === "usage")).toMatchObject([
			{ kind: "compaction_preview" },
		]);
		expect(saved(h)).toHaveLength(0);
		expect(h.getPendingResponseCount()).toBe(1);
	});

	it("does not start a review outside the terminal or during another compaction", async () => {
		const h = await setup();
		user(h, "older");
		user(h, "recent");
		const notify = vi.fn();
		const errors = vi.fn();
		const editor = vi.fn(async () => {
			await h.session.prompt("/compact-review");
			return undefined;
		});
		const uiContext = createTestUiContext({ editor, notify });
		await h.session.bindExtensions({ mode: "rpc", uiContext, onError: errors });
		h.setResponses([fauxAssistantMessage("Draft")]);
		await h.session.prompt("/compact-review");
		expect(errors).toHaveBeenCalledWith(
			expect.objectContaining({ error: expect.stringContaining("interactive terminal") }),
		);
		expect(h.getPendingResponseCount()).toBe(1);
		await h.session.bindExtensions({ mode: "tui", uiContext });
		await h.session.prompt("/compact-review");
		expect(editor).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining("idle"), "warning");
		expect(saved(h)).toHaveLength(0);
	});

	it("strips its own generated appendix on the next cut but keeps an edited summary intact", async () => {
		const h = await setup();
		user(h, "first");
		tool(h, fauxToolCall("write", { path: "prior.ts" }));
		user(h, "next");
		const edited = "Keep this example:\n\n<read-files>\nuser.ts\n</read-files>";
		const editor = vi
			.fn<ExtensionUIContext["editor"]>()
			.mockImplementationOnce(async (_title, draft) => draft)
			.mockResolvedValueOnce(edited);
		const notify = vi.fn();
		await h.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({ editor, notify, confirm: async () => true }),
		});
		const prompts: string[] = [];
		h.setResponses(
			["first", "second", "third"].map((text) => (context) => {
				prompts.push(getMessageText(context.messages.at(-1)));
				return fauxAssistantMessage(text);
			}),
		);
		await h.session.prompt("/compact-review");
		expect(notify).not.toHaveBeenCalledWith(expect.any(String), "error");
		expect(saved(h)).toMatchObject([{ summary: expect.stringContaining("prior.ts") }]);
		user(h, "third");
		await h.session.prompt("/compact-review");
		expect(prompts[1]).not.toContain("prior.ts");
		user(h, "fourth");
		await h.session.compact();
		expect(prompts[2]).toContain(edited);
	});

	it.each(["escape", "refuse"])("cancels on %s without a checkpoint or a second inference", async (action) => {
		const h = await setup();
		user(h, "older");
		user(h, "recent");
		await h.session.bindExtensions({
			mode: "tui",
			uiContext: createTestUiContext({
				editor: async () => (action === "escape" ? undefined : "Rejected"),
				confirm: async () => false,
			}),
		});
		h.setResponses([fauxAssistantMessage("Draft"), fauxAssistantMessage("Unreviewed")]);
		await h.session.prompt("/compact-review");
		expect(saved(h)).toHaveLength(0);
		expect(h.getPendingResponseCount()).toBe(1);
		expect(h.sessionManager.getBranch().filter((e) => e.type === "usage")).toMatchObject([
			{ kind: "compaction_preview" },
		]);
		expect((await h.session.compact()).summary).toBe("Unreviewed");
	});

	it.each([
		["compaction-model", "missing/model"],
		["compaction-model", "invalid"],
		["compaction-limit", "0"],
	])("rejects %s=%s before transmitting history", async (name, value) => {
		const h = await setup();
		user(h, "older");
		user(h, "recent");
		const notify = vi.fn();
		await h.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ notify }) });
		h.session.extensionRunner.setFlagValue(name, value);
		h.setResponses([fauxAssistantMessage("not sent")]);
		await expect(h.session.compact()).rejects.toThrow("cancelled");
		expect(notify).toHaveBeenCalledWith(expect.stringMatching(/model|limit/), "error");
		expect(saved(h)).toHaveLength(0);
		expect(h.getPendingResponseCount()).toBe(1);
	});
});
