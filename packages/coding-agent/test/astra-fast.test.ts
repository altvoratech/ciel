import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { assert, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth/auth-storage.ts";
import { resolveModelReference } from "../src/core/models/model-resolver.ts";
import { ModelRuntime } from "../src/core/models/model-runtime.ts";
import { getBranchSelection } from "../src/core/models/virtual-models.ts";
import { SessionManager } from "../src/core/session/session-manager.ts";

const astra = "gpt-6.3-astra";
const fast = "gpt-6.3-astra-fast";
const claims = btoa(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } }));

describe("Ciel Astra Fast", () => {
	it.each(["openai", "openai-codex"])("requests priority only for Fast and resumes it on %s", async (provider) => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				openai: { type: "api_key", key: "sk-fixture" },
				"openai-codex": {
					type: "oauth",
					access: `test.${claims}.test`,
					refresh: "fixture",
					expires: Date.now() + 3600000,
				},
			}),
			modelsPath: null,
			allowModelNetwork: false,
		});
		try {
			const models = await runtime.getAvailable(provider);
			const standard = models.find((m) => m.id === astra);
			const priority = models.find((m) => m.id === fast);
			assert.isDefined(standard);
			assert.isDefined(priority);
			expect(priority.name).toBe("GPT-6.3 Astra Fast");
			expect(getSupportedThinkingLevels(priority)).toEqual(getSupportedThinkingLevels(standard));
			expect(getSupportedThinkingLevels(priority)).toContain("max");
			expect(
				resolveModelReference(
					{ text: "astra", fuzzy: true, thinkingSuffix: "strict" },
					[standard, priority],
					() => true,
				),
			).toMatchObject({ status: "resolved", model: { id: astra } });

			const event = {
				type: "response.completed",
				response: {
					model: astra,
					status: "completed",
					usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 },
				},
			};
			const session = SessionManager.inMemory();
			for (const model of [priority, standard]) {
				session.appendModelChange(provider, model.id);
				let payload: unknown;
				const reply = await runtime.completeSimple(
					model,
					{ messages: [{ role: "user", content: "test", timestamp: 0 }] },
					{
						transport: "sse",
						reasoning: "max",
						onPayload(body) {
							payload = body;
						},
						fetch: async () =>
							new Response(`data: ${JSON.stringify(event)}\n\n`, {
								headers: { "content-type": "text/event-stream" },
							}),
					},
				);
				expect(reply.stopReason, reply.errorMessage).toBe("stop");
				expect(payload).toMatchObject({ model: astra });
				if (model === priority) expect(payload).toHaveProperty("service_tier", "priority");
				else expect(payload).not.toHaveProperty("service_tier");
				expect(reply.providerThinkingLevel).toBe("max");
				expect(reply.usage.cost.input).toBeCloseTo((standard.cost.input / 1000) * (model === priority ? 2 : 1), 8);
				session.appendMessage(reply);
				expect(getBranchSelection(session.getBranch(), (p, id) => runtime.getModel(p, id))).toEqual({
					provider,
					modelId: model.id,
				});
			}
		} finally {
			await runtime.dispose();
		}
	});
});
