import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { branchSnapshot } from "../../src/core/tools/conversation.ts";
import { createHarness, getMessageText } from "./harness.ts";

it("advises on transitions without copying task content or changing the plan", async () => {
	const h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	try {
		const hints: string[] = [];
		const prompts: string[] = [];
		const statuses = ["in_progress", "blocked", "in_progress", "completed", "in_progress"];
		const calls = statuses.map((status, revision) =>
			fauxToolCall("tasklist", {
				revision,
				tasks: [
					{
						...(revision ? { id: 1 } : {}),
						content: "private task",
						status,
						...(status === "blocked" ? { blockReason: "private reason" } : {}),
					},
				],
			}),
		);
		h.setResponses(
			[...calls, undefined, undefined].map((call) => (ctx: TranscriptContext) => {
				const lastAssistant = ctx.messages.findLastIndex((m) => m.role === "assistant");
				const notice = ctx.messages
					.slice(lastAssistant + 1)
					.find((m) => m.role === "user" && getMessageText(m).startsWith("<ciel-guardian>"));
				hints.push(getMessageText(notice));
				prompts.push(getCurrentSystemPrompt(ctx.messages));
				return call ? fauxAssistantMessage(call, { stopReason: "toolUse" }) : fauxAssistantMessage("done");
			}),
		);
		await h.session.prompt("Start");
		await h.session.prompt("Next");
		expect(prompts[0]).toContain("<ciel-mode>");
		expect(new Set(prompts).size).toBe(1);
		expect(prompts[0]).not.toContain("<ciel-guardian>");
		expect(prompts[0]).not.toContain("Task revision");
		for (const [index, signal] of ["blocked", "resumed", "completed", "reopened", "unresolved"].entries()) {
			expect(hints[index + 2]).toContain(`task.${signal} #1`);
		}
		expect(hints.join(" ")).not.toContain("private");
		expect(branchSnapshot(h.session.sessionManager)).toMatchObject({
			revision: 5,
			tasks: [{ id: 1, status: "in_progress" }],
		});
	} finally {
		h.cleanup();
	}
});

it("warns once after three rounds with no progress and ignores consultations", async () => {
	const h = await createHarness({ initialActiveToolNames: ["tasklist"] });
	try {
		const hints: string[] = [];
		const calls = [
			fauxToolCall("tasklist", {
				tasks: [
					{ content: "Run", status: "in_progress" },
					{ content: "Wait", status: "pending" },
				],
			}),
			...Array.from({ length: 4 }, () => fauxToolCall("tasklist", {})),
			undefined,
		];
		h.setResponses(
			calls.map((call) => (ctx: TranscriptContext) => {
				hints.push(getMessageText(ctx.messages.at(-1)));
				return call ? fauxAssistantMessage(call, { stopReason: "toolUse" }) : fauxAssistantMessage("done");
			}),
		);
		await h.session.prompt("Start");
		expect(hints.map((hint) => hint.includes("task.stalled #1"))).toEqual([false, false, false, false, true, false]);
		expect(hints.join(" ")).not.toContain("task.stalled #2");
		const snapshots = h.session.messages.filter((m) => m.role === "custom" && m.customType === "ciel-tasks");
		expect(snapshots).toHaveLength(1);
		expect(snapshots[0]).toMatchObject({ display: false });
	} finally {
		h.cleanup();
	}
});
