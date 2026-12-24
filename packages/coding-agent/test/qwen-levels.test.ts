// Capture the OpenAI-compatible request before any network I/O.
import { type Api, clampThinkingLevel, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it, vi } from "vitest";
import { ModelsDevSource, withRemoteCatalog } from "../src/core/models/providers/remote-catalog-provider.ts";

async function payload(model: Model<Api>, level: ModelThinkingLevel) {
	const reasoning = clampThinkingLevel(model, level);
	let body: unknown;
	await streamSimple(
		model,
		{ messages: [{ role: "user", content: "test", timestamp: 0 }] },
		{
			apiKey: "fixture",
			reasoning: reasoning === "off" ? undefined : reasoning,
			onPayload(params) {
				body = params;
				throw new Error("Captured request");
			},
		},
	).result();
	expect(body).toBeDefined();
	return body;
}

const plans = builtinProviders().filter((provider) => provider.id.startsWith("qwen-token-plan"));
describe("Qwen Token Plan (Ciel runtime)", () => {
	it.each(plans)("maps levels and budgets on $id", async (base) => {
		const provider = withRemoteCatalog(base);
		const models = provider.getModels();
		const model = (id: string) => {
			const found = models.find((m) => m.id === id);
			if (!found) throw new Error(`Missing ${id}`);
			return found;
		};
		const qwen = model("qwen3.8-max");
		for (const [level, effort] of [
			["minimal", "low"],
			["high", "xhigh"],
			["max", "xhigh"],
		] as const) {
			expect(clampThinkingLevel(qwen, level)).toBe(level);
			const body = await payload(qwen, level);
			expect(body).toMatchObject({ enable_thinking: true, reasoning_effort: effort });
			expect(body).not.toHaveProperty("thinking_budget");
		}
		for (const id of ["qwen3.6-flash", "qwen3.7-max"]) {
			const body = await payload(model(id), "medium");
			expect(body).toMatchObject({ enable_thinking: true, thinking_budget: expect.any(Number) });
			expect(body).not.toHaveProperty("reasoning_effort");
		}
		for (const id of ["glm-5.2", "deepseek-v4-pro"]) {
			expect(await payload(model(id), "medium")).toMatchObject({
				enable_thinking: true,
				reasoning_effort: id === "glm-5.2" ? "medium" : "high",
				thinking_budget: expect.any(Number),
			});
		}
		for (const id of ["qwen3.8-max", "glm-5.2", "deepseek-v4-pro"]) {
			const off = await payload(model(id), "off");
			expect(off).toMatchObject({ enable_thinking: false });
			expect(off).not.toHaveProperty("thinking_budget");
			expect(off).not.toHaveProperty("reasoning_effort");
		}
		if (base.id.includes("individual")) {
			expect(await payload(model("glm-5.3"), "off")).toMatchObject({
				enable_thinking: true,
				reasoning_effort: "low",
			});
			expect(await payload(model("deepseek-v4-flash-0731"), "xhigh")).toMatchObject({
				reasoning_effort: "high",
				thinking_budget: expect.any(Number),
			});
			for (const id of ["deepseek-v4-pro-0813", "deepseek-v4.1-flash", "glm-5.3"]) {
				const body = await payload(model(id), "xhigh");
				expect(body).toMatchObject({ reasoning_effort: id.endsWith("0813") ? "high" : "max" });
				expect(body).not.toHaveProperty("thinking_budget");
			}
		}
		expect(provider.getAllModels?.().find((m) => m.id === qwen.id)).toEqual(qwen);
		expect(models.find((m) => m.id === "glm-5.1")).toEqual(base.getModels().find((m) => m.id === "glm-5.1"));
	});

	it("uses a stored catalog without changing it, and can opt out", async () => {
		expect(plans).toHaveLength(4);
		const base = plans[0];
		const provider = withRemoteCatalog(base);
		const stored = { ...base.getModels().find((m) => m.id === "glm-5.2")!, id: "glm-5.4", name: "stored" };
		await provider.refreshModels?.({
			credential: { type: "api_key" },
			stored: { models: [stored], source: new ModelsDevSource().url },
			allowNetwork: false,
			signal: new AbortController().signal,
			publish: async (publication) => {
				publication.update?.();
				return true;
			},
		});
		const glm = provider.getModels().find((m) => m.id === stored.id)!;
		expect(glm.name).toBe("stored");
		expect(await payload(glm, "off")).toMatchObject({ enable_thinking: true, reasoning_effort: "low" });
		expect(stored.thinkingLevelMap?.minimal).toBeNull();
		vi.stubEnv("CIEL_QWEN", "0");
		expect(withRemoteCatalog(base).getModels()).toEqual(base.getModels());
	});
});
