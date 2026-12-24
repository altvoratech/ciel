import type { AnyModel, Model } from "../src/types.ts";
import { buildCatalog } from "./build.ts";
import {
	supportsClaudeMidConvoChanges,
	supportsClaudeMidConvoEffort,
	supportsClaudeSystemUpdates,
} from "./families/anthropic.ts";
import { PROVIDERS } from "./providers/index.ts";
import { MODELS_DEV_URL, type ModelsDevV2Catalog, modelsDevModelsOfType } from "./sources/models-dev.ts";

export { MODELS_DEV_URL };

/** A bundled snapshot can predate the client's protocol support. Never promote a proxy by model name. */
export function withClaudeCapabilities(model: Model<"anthropic-messages">): Model<"anthropic-messages"> {
	if (model.provider !== "anthropic" || !supportsClaudeSystemUpdates(model.id)) return model;
	return {
		...model,
		compat: {
			supportsMidConvoSystemMessages: true,
			...(supportsClaudeMidConvoChanges(model.id) ? { supportsMidConvoToolChanges: true } : {}),
			...(supportsClaudeMidConvoEffort(model.id) ? { supportsMidConvoEffort: true } : {}),
			...model.compat,
		},
	};
}

/** Only use models.dev for metadata. Provider hooks own API selection and the client pins trusted endpoints. */
export function runtimeCatalog(value: unknown): Map<string, AnyModel[]> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid models.dev catalog");
	const sources = value as ModelsDevV2Catalog;
	let hasChat = false;
	for (const [provider, entry] of Object.entries(sources)) {
		for (const model of Object.values(entry?.models ?? {})) {
			if (
				!model ||
				typeof model.id !== "string" ||
				!model.id ||
				typeof model.type !== "string" ||
				typeof model.name !== "string"
			) {
				throw new Error(`Invalid models.dev model for ${provider}`);
			}
		}
		hasChat ||= modelsDevModelsOfType(sources, provider, "chat").some((model) => model.toolCall);
	}
	if (!hasChat) throw new Error("No tool-capable models in models.dev catalog");
	// Independent feeds (NIM, OpenRouter, Vercel, Radius) are not part of this response.
	const catalogs = buildCatalog(
		PROVIDERS,
		{
			modelsDev: sources,
			modelsDevDecisions: {},
			nvidiaModelIds: new Map(),
			openRouter: { chat: [], images: [], classifiers: [] },
			aiGateway: { chat: [], classifiers: [] },
			radius: { chat: [], images: [], classifiers: [] },
		},
		false,
	);
	const result = new Map<string, AnyModel[]>();
	for (const [id, catalog] of Object.entries(catalogs)) {
		const models = [...catalog.chat, ...catalog.image, ...catalog.classifier];
		if (models.length) result.set(id, models);
	}
	return result;
}
