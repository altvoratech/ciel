import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxThinking,
	fauxToolCall,
	getCurrentSystemMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarness, getMessageText, getToolResult } from "./harness.ts";

function guidance(ctx: TranscriptContext) {
	return getCurrentSystemMessage(ctx.messages)?.sections?.["ciel-guardian"] ?? "";
}

it("reports multiple conflicts atomically and remembers edit failures across successful inspections", async () => {
	const h = await createHarness({
		initialActiveToolNames: ["edit", "read"],
		prepareProject(dir) {
			writeFileSync(join(dir, "file.txt"), "first\nsame\nsame\n");
		},
	});
	try {
		const hints: string[] = [];
		const edit = (path: string, ...texts: string[]) =>
			fauxToolCall("edit", {
				path,
				edits: texts.map((oldText) => ({ oldText, newText: "updated" })),
			});
		const batch = edit("file.txt", "first", "missing", "same");
		let error = "";
		h.setResponses(
			[
				batch,
				fauxToolCall("read", { path: "file.txt" }),
				edit("./file.txt", "same"),
				edit("file.txt", "first"),
				edit("file.txt", "missing"),
				undefined,
			].map((call) => (ctx: TranscriptContext) => {
				if (hints.length === 1) {
					error = getMessageText(getToolResult(h, "edit"));
					expect(readFileSync(join(h.tempDir, "file.txt"), "utf8")).toBe("first\nsame\nsame\n");
				}
				hints.push(guidance(ctx));
				return call ? fauxAssistantMessage(call, { stopReason: "toolUse" }) : fauxAssistantMessage("done");
			}),
		);
		await h.session.prompt("Update file.txt");
		expect(error).toContain("Could not find edits[1]");
		expect(error).toContain("2 occurrences of edits[2]");
		expect(hints[1]).toContain("Do not resend");
		expect(hints[2]).toBe("");
		expect(hints[3]).toContain("same file failed again");
		expect(hints[5]).toContain("Do not resend");
		expect(readFileSync(join(h.tempDir, "file.txt"), "utf8")).toBe("updated\nsame\nsame\n");
	} finally {
		h.cleanup();
	}
});

it("signals repeated reasoning during streaming and advises the next call without replaying the tool", async () => {
	const h = await createHarness({ initialActiveToolNames: ["ls"] });
	try {
		const hints: string[] = [];
		const text = "This private marker should never be copied into any guidance. ".repeat(40);
		h.setResponses([
			() => fauxAssistantMessage([fauxThinking(text), fauxToolCall("ls", { path: "." })], { stopReason: "toolUse" }),
			(ctx) => {
				hints.push(guidance(ctx));
				return fauxAssistantMessage("done");
			},
			(ctx) => {
				hints.push(guidance(ctx));
				return fauxAssistantMessage("next");
			},
		]);
		await h.session.prompt("Inspect");
		await h.session.prompt("Next request");
		expect(h.eventsOfType("ciel_thinking_loop")).toHaveLength(1);
		expect(h.eventsOfType("tool_execution_start")).toHaveLength(1);
		expect(hints[0]).toContain("reasoning repeated");
		expect(hints[0]).not.toContain("private marker");
		expect(hints[1]).toBe("");
	} finally {
		h.cleanup();
	}
});

it("checks slow investigations by model time, not tool volume or round trips alone", async () => {
	const h = await createHarness({
		initialActiveToolNames: ["ls", "read"],
		prepareProject(dir) {
			writeFileSync(join(dir, "a.txt"), "a");
		},
	});
	try {
		const hints: string[] = [];
		const rounds = (count: number, durationMs: number) =>
			Array.from({ length: count }, () => (ctx: TranscriptContext) => {
				hints.push(guidance(ctx));
				return {
					...fauxAssistantMessage([fauxToolCall("ls", { path: "." }), fauxToolCall("read", { path: "a.txt" })], {
						stopReason: "toolUse",
					}),
					durationMs,
				};
			});
		const finish = (ctx: TranscriptContext) => {
			hints.push(guidance(ctx));
			return fauxAssistantMessage("done");
		};
		h.setResponses([...rounds(12, 15000), finish, ...rounds(20, 2000), finish]);
		await h.session.prompt("Slow investigation");
		await h.session.prompt("Fast investigation");
		expect(hints.filter(Boolean)).toEqual([
			expect.stringContaining("6 model calls, 90 seconds of model time, 12 direct"),
			expect.stringContaining("12 model calls, 180 seconds of model time, 24 direct"),
		]);
	} finally {
		h.cleanup();
	}
});

it("advises slow Bash inspection and lets a request over 20 minutes finish", async () => {
	const h = await createHarness({ initialActiveToolNames: ["bash"] });
	try {
		const hints: string[] = [];
		h.setResponses(
			["pwd", "ls", "ls -a", ""].map((command) => (ctx: TranscriptContext) => {
				hints.push(guidance(ctx));
				return command
					? {
							...fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }),
							durationMs: 401000,
						}
					: fauxAssistantMessage("finished");
			}),
		);
		await h.session.prompt("Inspect the working directory");
		expect(hints.slice(0, 3)).toEqual(["", "", ""]);
		expect(hints[3]).toContain("3 model calls, 1203 seconds of model time, 3 direct");
		expect(h.eventsOfType("agent_settled").at(-1)?.aborted).toBe(false);
	} finally {
		h.cleanup();
	}
});

it("responds to a policy denial with only available readers and clears the advice on a new request", async () => {
	const h = await createHarness({ initialActiveToolNames: ["read", "bash"] });
	try {
		await h.session.prompt("/ciel modo analise");
		const hints: string[] = [];
		const reply = (ctx: TranscriptContext) => {
			hints.push(guidance(ctx));
			return fauxAssistantMessage("done");
		};
		h.setResponses([
			() => fauxAssistantMessage(fauxToolCall("bash", { command: "true" }), { stopReason: "toolUse" }),
			reply,
			reply,
		]);
		await h.session.prompt("Inspect files");
		await h.session.prompt("Next");
		expect(getToolResult(h, "bash").isError).toBe(true);
		expect(hints[0]).toContain("policy denied");
		expect(hints[0]).toContain("Available readers: read");
		expect(hints[0]).not.toContain("bash");
		expect(hints[1]).toBe("");
	} finally {
		h.cleanup();
	}
});

it("asks for a rewrite when the policy could not check the command, and not when it forbids the operation", async () => {
	const h = await createHarness({ initialActiveToolNames: ["read", "bash"] });
	try {
		const hints: string[] = [];
		const reply = (ctx: TranscriptContext) => {
			hints.push(guidance(ctx));
			return fauxAssistantMessage("done");
		};
		const bash = (command: string) => () =>
			fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" });
		// The last one is both unverifiable and forbidden.
		h.setResponses([bash("$TOOL x"), reply, bash("sudo true"), reply, bash("$TOOL x; sudo true"), reply]);
		for (const text of ["One", "Two", "Three"]) await h.session.prompt(text);
		expect(hints[0]).toContain("could not check the last call as written");
		expect(hints[0]).toContain("A validation request does not authorize staging");
		expect(hints[0]).toContain("unless that exact scope is already authorized");
		expect(hints[0]).not.toContain("git add .");
		expect(hints[0]).not.toContain("policy denied");
		for (const hint of hints.slice(1)) {
			expect(hint).toContain("policy denied");
			expect(hint).not.toContain("as written");
		}
	} finally {
		h.cleanup();
	}
});

it("warns once on the third repeated call, ignoring intent but respecting pagination and new requests", async () => {
	const h = await createHarness({
		initialActiveToolNames: ["read"],
		prepareProject(dir) {
			writeFileSync(join(dir, "a.txt"), "a\nb\nc\n");
		},
	});
	try {
		const hints: string[] = [];
		h.setResponses(
			[1, 2, 3, 3, 3, 3, 0, 0].map((offset, index) => (ctx: TranscriptContext) => {
				hints.push(guidance(ctx));
				return offset
					? fauxAssistantMessage(fauxToolCall("read", { i: `Read ${index}`, path: "a.txt", offset, limit: 1 }), {
							stopReason: "toolUse",
						})
					: fauxAssistantMessage("done");
			}),
		);
		await h.session.prompt("Check a.txt");
		await h.session.prompt("Next");
		expect(hints.map(Boolean)).toEqual([false, false, false, false, false, true, false, false]);
		expect(hints[5]).toContain("repeated the same operation");
		expect(getToolResult(h, "read").isError).toBe(false);
	} finally {
		h.cleanup();
	}
});

it("reports allSettled failures before the next inference in Analysis, using the real project directory", async () => {
	const h = await createHarness({
		extensionFactories: [createCodemodeExtension()],
		prepareProject(dir) {
			mkdirSync(join(dir, ".git"));
			writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(dir, "ok"), "saved");
		},
	});
	try {
		await h.session.prompt("/ciel modo analise");
		let hint = "";
		h.setResponses([
			() =>
				fauxAssistantMessage(
					fauxToolCall("ciel_consulta", {
						code: `return (await Promise.allSettled(["a","b","c","ok"].map(path => tools.read({path})))).map(x => x.status);`,
					}),
					{ stopReason: "toolUse" },
				),
			(ctx) => {
				hint = guidance(ctx);
				return fauxAssistantMessage("done");
			},
		]);
		await h.session.prompt("Check the files");
		const batch = getToolResult(h, "ciel_consulta");
		expect(batch.isError, getMessageText(batch)).toBe(false);
		expect(hint).toContain("recorded: 4; failed: 3; unfinished: 0");
		expect(hint).toContain("Three consecutive operations failed");
		expect(hint).toContain(`Working directory: ${h.tempDir}. Git root: ${h.tempDir}`);
		expect(hint).not.toContain("bash");
	} finally {
		h.cleanup();
	}
});

it("redirects a sequence of different empty searches and flags a truncated match", async () => {
	const h = await createHarness({
		initialActiveToolNames: ["grep", "read"],
		prepareProject(dir) {
			writeFileSync(join(dir, "data.txt"), `${"x".repeat(900)}match`);
		},
	});
	try {
		const hints: string[] = [];
		h.setResponses(
			["absent", "missing", "nothing", "match", ""].map((pattern) => (ctx: TranscriptContext) => {
				hints.push(guidance(ctx));
				return pattern
					? fauxAssistantMessage(fauxToolCall("grep", { path: "data.txt", pattern }), { stopReason: "toolUse" })
					: fauxAssistantMessage("done");
			}),
		);
		await h.session.prompt("Search data.txt");
		expect(hints[3]).toContain("Three consecutive searches");
		expect(hints[4]).toContain("truncated");
		expect(hints[4]).not.toContain("Three consecutive searches");
	} finally {
		h.cleanup();
	}
});
