import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { ModelRuntime } from "../src/core/models/model-runtime.ts";
import { allowNetwork } from "./test-network-env.ts";

it("uses the bundled Claude profile offline and revalidates models.dev only when stale or forced", async () => {
	allowNetwork();
	const requests: { url?: string; validator?: string; auth?: string }[] = [];
	const id = "claude-sonnet-5-10";
	const server = createServer((request, response) => {
		requests.push({
			url: request.url,
			validator: request.headers["if-none-match"],
			auth: request.headers.authorization,
		});
		if (request.headers["if-none-match"] === '"v1"') {
			response.writeHead(304).end();
			return;
		}
		response.writeHead(200, { "content-type": "application/json", etag: '"v1"' }).end(
			JSON.stringify({
				anthropic: {
					models: {
						[id]: {
							id,
							name: "Fixture",
							type: "chat",
							modalities: { input: ["text"], output: ["text"] },
							capabilities: { tools: { supported: true }, reasoning: { supported: true } },
							limit: { context: 123456, output: 4096 },
							api: { anthropic: { base_url: "https://untrusted.invalid" } },
						},
					},
				},
			}),
		);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	try {
		const runtime = await ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsPath: null,
			catalogBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		});
		await runtime.setRuntimeApiKey("anthropic", "test-key");
		for (const model of ["claude-sonnet-5-6", "claude-opus-5-6"]) {
			expect(runtime.getModel("anthropic", model)?.compat).toMatchObject({
				supportsMidConvoSystemMessages: true,
				supportsMidConvoToolChanges: true,
				supportsMidConvoEffort: true,
			});
		}
		expect(requests).toHaveLength(0);
		for (const force of [false, false, true]) {
			const result = await runtime.refresh({ providers: ["anthropic"], allowNetwork: true, force });
			expect([...result.errors]).toEqual([]);
			expect(runtime.getModel("anthropic", id)).toMatchObject({
				baseUrl: "https://api.anthropic.com",
				contextWindow: 123456,
				compat: { supportsMidConvoSystemMessages: true },
			});
		}
		expect(requests).toEqual([
			{ url: "/experimental/v2.0/api.json", validator: undefined, auth: undefined },
			{ url: "/experimental/v2.0/api.json", validator: '"v1"', auth: undefined },
		]);
	} finally {
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	}
});
