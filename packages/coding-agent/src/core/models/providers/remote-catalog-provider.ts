import {
	type AnyModel,
	getModelType,
	isModelType,
	type Model,
	type Provider,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { MODELS_DEV_URL, runtimeCatalog, withClaudeCapabilities } from "@earendil-works/pi-ai/catalog";
import { VERSION } from "../../../config.ts";
import { fetchWithRetry } from "../../../utils/management-http.ts";
import { getPiUserAgent } from "../../../utils/pi-user-agent.ts";
import { qwenLevels, qwenPlans } from "./qwen-levels.ts";

export const REMOTE_CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;

type CatalogResponse = { catalog: Map<string, AnyModel[]>; etag?: string } | undefined;

/** One public, credential-free v2 download shared by the configured providers of a runtime. */
export class ModelsDevSource {
	readonly url: string;
	private readonly pending = new Map<
		string | undefined,
		{ request: Promise<CatalogResponse>; controller: AbortController; readers: number }
	>();

	constructor(baseUrl?: string) {
		this.url = baseUrl ? new URL(new URL(MODELS_DEV_URL).pathname, baseUrl).href : MODELS_DEV_URL;
	}

	private async load(signal: AbortSignal, validator?: string): Promise<CatalogResponse> {
		const response = await fetchWithRetry(
			new URL(this.url),
			{
				headers: {
					accept: "application/json",
					"User-Agent": getPiUserAgent(VERSION),
					...(validator ? { "if-none-match": validator } : {}),
				},
				signal,
			},
			{ attemptTimeoutMs: 4_000 },
		);
		if (response.status === 304 && validator) return undefined;
		if (!response.ok) throw new Error(`models.dev request failed: ${response.status}`);
		return { catalog: runtimeCatalog(await response.json()), etag: response.headers.get("etag") ?? undefined };
	}

	async read(signal: AbortSignal, validator?: string): Promise<CatalogResponse> {
		signal.throwIfAborted();
		let batch = this.pending.get(validator);
		if (!batch) {
			const controller = new AbortController();
			batch = { controller, request: this.load(controller.signal, validator), readers: 0 };
			this.pending.set(validator, batch);
		}
		batch.readers++;
		const current = batch;
		const release = () => {
			if (--current.readers === 0) {
				this.pending.delete(validator);
				current.controller.abort();
			}
		};
		signal.addEventListener("abort", release, { once: true });
		try {
			return await current.request;
		} finally {
			signal.removeEventListener("abort", release);
			if (!signal.aborted) release();
		}
	}
}

function mergeModels<TModel extends AnyModel>(baseline: readonly TModel[], dynamic: readonly TModel[]): TModel[] {
	const merged = new Map<string, TModel>();
	for (const model of [...baseline, ...dynamic]) merged.set(`${getModelType(model)}\0${model.id}`, model);
	return [...merged.values()];
}

/** Replaces the catalog with a credential-specific model list. */
export type PersonalizeCatalog = (
	catalog: readonly AnyModel[],
	context: RefreshModelsContext,
) => Promise<readonly AnyModel[]>;

/** Apply public metadata only on endpoints already trusted by the bundled provider. */
export function withRemoteCatalog(provider: Provider, source = new ModelsDevSource()): Provider {
	let dynamicModels: readonly AnyModel[] = [];
	const builtin = () => provider.getAllModels?.() ?? provider.getModels();
	const baseline = () =>
		provider.id === "anthropic"
			? builtin().map((model) =>
					isModelType(model, "chat") && model.api === "anthropic-messages"
						? withClaudeCapabilities(model as Model<"anthropic-messages">)
						: model,
				)
			: builtin();
	const adjustLevels = qwenPlans.has(provider.id) && process.env.CIEL_QWEN !== "0";
	const offerAstraFast = provider.id === "openai" || provider.id === "openai-codex";
	const getAllModels = () => {
		const models = mergeModels(baseline(), dynamicModels);
		if (offerAstraFast) {
			const astra = models.find((m) => m.id === "gpt-6.3-astra");
			const id = "gpt-6.3-astra-fast";
			if (astra && isModelType(astra, "chat") && !models.some((m) => m.id === id && isModelType(m, "chat"))) {
				models.push({
					...astra,
					id,
					name: "GPT-6.3 Astra Fast",
					// A fuzzy lookup for Astra must not opt into priority processing.
					rank: (astra.rank ?? 0) + 1,
					responsesAlias: { model: astra.id, serviceTier: "priority" },
				});
			}
		}
		return adjustLevels ? models.map(qwenLevels) : models;
	};

	return {
		...provider,
		getModels: () => getAllModels().filter((model) => isModelType(model, "chat")),
		getAllModels,
		refreshModelsAuth: "configured",
		refreshModels: async (context) => {
			const stored = context.stored?.source === source.url ? context.stored : undefined;
			const trusted = builtin();
			const allowed = (model: AnyModel) =>
				model.provider === provider.id &&
				trusted.some((base) => base.api === model.api && base.baseUrl === model.baseUrl);
			const restored = stored?.models.filter(allowed) ?? [];
			if (
				!(await context.publish({
					update: () => {
						dynamicModels = restored;
					},
				}))
			)
				return;
			if (!context.allowNetwork || context.signal.aborted) return;
			if (!context.force && stored?.checkedAt && Date.now() - stored.checkedAt < REMOTE_CATALOG_REFRESH_INTERVAL_MS)
				return;
			const response = await source.read(context.signal, restored.length ? stored?.etag : undefined);
			if (context.signal.aborted) return;
			const checkedAt = Date.now();
			if (!response) {
				if (stored) await context.publish({ persist: { ...stored, checkedAt } });
				return;
			}
			const models = response.catalog.get(provider.id)?.filter(allowed) ?? [];
			if (!models.length && restored.length) return;
			await context.publish({
				persist: { models, checkedAt, source: source.url, etag: response.etag },
				update: () => {
					dynamicModels = models;
				},
			});
		},
	};
}

/**
 * Rewrite a saved OpenRouter list from pi 1.7.0 or older, where `openrouter-images` meant the chat
 * completions image API, to `openrouter-chat-images`. `openrouter-images` now means `POST /images`,
 * so a stale list would send chat-only image models there until the next network refresh, which
 * print mode never runs. A list saved after the rename always holds `openrouter-chat-images` models,
 * so a list with image models but none of those is old. Remove once `MINIMUM_PI_VERSION` passes 1.7.x.
 */
function migrateOpenRouterChatImageApi(models: readonly AnyModel[]): readonly AnyModel[] {
	if (!models.some((model) => model.api === "openrouter-images")) return models;
	if (models.some((model) => model.api === "openrouter-chat-images")) return models;
	return models.map((model) =>
		model.api === "openrouter-images" ? { ...model, api: "openrouter-chat-images" } : model,
	);
}

/** OpenRouter has its own authenticated model list, including per-key limits. */
export function withPersonalizedCatalog(provider: Provider, personalize: PersonalizeCatalog): Provider {
	let personalModels: readonly AnyModel[] = [];
	const builtinModels = (): readonly AnyModel[] => provider.getAllModels?.() ?? provider.getModels();
	const getAllModels = (): readonly AnyModel[] => (personalModels.length > 0 ? personalModels : builtinModels());

	return {
		...provider,
		getModels: () => getAllModels().filter((model) => isModelType(model, "chat")),
		getAllModels,
		refreshModels: async (context) => {
			const restored = migrateOpenRouterChatImageApi(
				(context.stored?.models ?? []).filter((model) => model.provider === provider.id),
			);
			if (
				!(await context.publish({
					update: () => {
						personalModels = restored;
					},
				}))
			) {
				return;
			}
			if (!context.allowNetwork || context.signal.aborted) return;

			const personalized = await personalize(builtinModels(), context);
			if (context.signal.aborted) return;
			await context.publish({
				persist: { models: personalized, checkedAt: Date.now() },
				update: () => {
					personalModels = personalized;
				},
			});
		},
	};
}
