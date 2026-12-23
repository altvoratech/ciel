import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import type { RunTraceRecord } from "../../src/core/diagnostics/run-trace.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { createTestResourceLoader } from "../utilities.ts";
import { createHarness } from "./harness.ts";

it("appends opt-in Pi metrics to the SDK session trace without capturing content", async () => {
	const harness = await createHarness();
	try {
		const dir = harness.tempDir;
		const { session } = await createAgentSession({
			cwd: dir,
			agentDir: dir,
			model: harness.getModel(),
			modelRuntime: harness.session.modelRuntime,
			sessionManager: SessionManager.create(dir, join(dir, "sessions")),
			settingsManager: harness.settingsManager,
			resourceLoader: createTestResourceLoader(),
			noTools: "all",
		});
		try {
			const base = session.sessionFile!.replace(/\.jsonl$/, "");
			const trace = () => readFileSync(`${base}.trace.ndjson`, "utf8");
			vi.stubEnv("CIEL_TRACE_PAYLOAD", "0");
			vi.stubEnv("CIEL_TRACE_TELEMETRY", undefined);
			harness.setResponses([fauxAssistantMessage("control"), fauxAssistantMessage("private-answer-marker")]);
			await session.prompt("control");
			await session.flushRunTrace();
			expect(trace()).not.toContain('"type":"model_telemetry"');

			vi.stubEnv("CIEL_TRACE_TELEMETRY", "1");
			await session.prompt("private-prompt-marker");
			await session.flushRunTrace();
			const raw = trace();
			const records = raw
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as RunTraceRecord);
			const run = records.findLast((record) => record.type === "run_start")?.run;
			const telemetry = records.filter((record) => record.type === "model_telemetry");
			expect(telemetry).toEqual([
				expect.objectContaining({
					run,
					model: `${harness.getModel().provider}/${harness.getModel().id}`,
					n: 2,
					spans: expect.arrayContaining([
						expect.objectContaining({
							name: "pi.ai.request",
							attributes: expect.objectContaining({ stop: "stop", "usage.input": expect.any(Number) }),
							events: expect.arrayContaining([
								expect.objectContaining({ name: "pi.ai.first_chunk" }),
								expect.objectContaining({
									name: "pi.ai.block",
									attributes: expect.objectContaining({ type: "text" }),
								}),
							]),
						}),
					]),
					metrics: expect.arrayContaining([
						expect.objectContaining({ name: "pi.ai.request.duration", value: expect.any(Number) }),
						expect.objectContaining({ name: "pi.ai.first_chunk.duration", value: expect.any(Number) }),
						expect.objectContaining({
							name: "pi.ai.tokens",
							attributes: expect.objectContaining({ kind: "input" }),
							value: expect.any(Number),
						}),
						expect.objectContaining({ name: "pi.ai.cost", value: expect.any(Number) }),
					]),
				}),
			]);
			expect(raw).not.toContain("private-prompt-marker");
			expect(raw).not.toContain("private-answer-marker");
			expect(existsSync(`${base}.payload.ndjson`)).toBe(false);

			vi.stubEnv("CIEL_TRACE_PAYLOAD", "1");
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: "private-test-failure" }),
			]);
			await session.prompt("error case");
			expect(trace()).not.toContain("private-test-failure");
			expect(trace()).toContain('"status":"error"');
			expect(readFileSync(`${base}.payload.ndjson`, "utf8")).toContain("private-test-failure");
		} finally {
			session.dispose();
		}
	} finally {
		harness.cleanup();
		vi.unstubAllEnvs();
	}
});
