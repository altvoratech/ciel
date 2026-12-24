// Anthropic Claude models: facts that hold on every host that serves them.
// Ids appear dashed (claude-opus-4-8), dotted (claude-opus-4.8), prefixed
// (anthropic/claude-opus-4.8), and dated (claude-opus-5-20260723).

import type { Model, ThinkingLevelMap } from "../../src/types.ts";
import { type ChatModel, mergeCompat, mergeThinking, type ProviderContext } from "../define.ts";
import { normalizeModelsDevModel } from "../sources/models-dev.ts";

function stripPrefix(modelId: string): string {
	return modelId.toLowerCase().replace(/^~?anthropic\//, "");
}

/** Parse only versioned IDs, not moving aliases or arbitrary gateway suffixes. */
function claudeVersion(id: string) {
	const parts = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[.-](\d{1,3}))?(?:-\d{8})?$/.exec(id);
	if (!parts) return undefined;
	const [, family, major, minor] = parts;
	return {
		family,
		atLeast: (generation: number, revision = 0) =>
			Number(major) > generation || (Number(major) === generation && Number(minor ?? 0) >= revision),
	};
}

export function supportsClaudeMidConvoEffort(modelId: string): boolean {
	const version = claudeVersion(stripPrefix(modelId));
	if (!version) return false;
	switch (version.family) {
		case "opus":
			return version.atLeast(5);
		case "sonnet":
		case "haiku":
			return version.atLeast(5, 5);
		default:
			return version.atLeast(5, 1);
	}
}

/** Tool changes have a narrower support matrix than system messages. */
export function supportsClaudeMidConvoChanges(modelId: string): boolean {
	const version = claudeVersion(modelId);
	if (!version) return false;
	switch (version.family) {
		case "opus":
			return version.atLeast(4, 8);
		case "sonnet":
		case "haiku":
			return version.atLeast(5, 5);
		default:
			return version.atLeast(5);
	}
}

export function supportsClaudeSystemUpdates(modelId: string): boolean {
	const version = claudeVersion(modelId);
	return !!version && (version.family === "opus" ? version.atLeast(4, 8) : version.atLeast(5));
}

export function hasClaudeExtendedEffort(modelId: string): boolean {
	const version = claudeVersion(modelId);
	return !!version && ["opus", "sonnet", "haiku"].includes(version.family) && version.atLeast(5, 5);
}

/** Enable per-message effort changes. */
export function enableClaudeMidConvoEffort(model: Model<"anthropic-messages">): void {
	mergeCompat(model, { supportsMidConvoEffort: true });
}

function idIncludesAny(modelId: string, fragments: readonly string[]): boolean {
	return fragments.some((fragment) => modelId.includes(fragment));
}

const ADAPTIVE_THINKING = [
	"opus-4-6",
	"opus-4.6",
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-4-6",
	"sonnet-4.6",
	"sonnet-5",
	"sonnet.5",
	"haiku-5",
	"haiku.5",
	"fable-5",
	"mythos-5",
];
/**
 * OpenRouter's `~anthropic/claude-*-latest` aliases follow the newest model of each family,
 * all of which use adaptive thinking.
 */
function isClaudeLatestAlias(modelId: string): boolean {
	return /^~anthropic\/claude-[a-z]+-latest$/.test(modelId);
}

const TEMPERATURE_UNSUPPORTED = [
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-5",
	"sonnet.5",
	"haiku-5-5",
	"haiku-5.5",
];
const MAX_EFFORT_ONLY = ["opus-4-6", "opus-4.6", "sonnet-4-6", "sonnet-4.6"];
const XHIGH_AND_MAX_EFFORT = [
	"opus-4-7",
	"opus-4.7",
	"opus-4-8",
	"opus-4.8",
	"opus-5",
	"opus.5",
	"sonnet-5",
	"sonnet.5",
	"haiku-5",
	"haiku.5",
];

/**
 * Adaptive thinking effort levels (per Anthropic adaptive thinking docs):
 * "max" is available on all adaptive-thinking Claude models; "xhigh" only on
 * Opus 4.7/4.8/5, Sonnet 5, Haiku 5.5, and Fable 5.
 */
export function applyClaudeFamilyRules(model: ChatModel, ctx: ProviderContext): void {
	if (idIncludesAny(model.id, MAX_EFFORT_ONLY)) mergeThinking(model, { max: "max" });
	if (idIncludesAny(model.id, XHIGH_AND_MAX_EFFORT)) mergeThinking(model, { xhigh: "xhigh", max: "max" });
	if (model.id.includes("fable-5")) mergeThinking(model, { xhigh: "xhigh", max: "max" });
	if (cannotTurnThinkingOff(model, ctx)) mergeThinking(model, { off: null });
	if (model.api !== "anthropic-messages") return;
	const messagesModel = model as Model<"anthropic-messages">;
	if (isClaudeLatestAlias(model.id) || idIncludesAny(model.id, ADAPTIVE_THINKING)) {
		mergeCompat(messagesModel, { forceAdaptiveThinking: true });
	}
	if (
		hasClaudeExtendedEffort(stripPrefix(model.id)) ||
		idIncludesAny(model.id.toLowerCase(), TEMPERATURE_UNSUPPORTED)
	) {
		mergeCompat(messagesModel, { supportsTemperature: false });
	}
}

/**
 * Whether Anthropic's own models.dev entry for this Claude model lists no thinking toggle. Such
 * models reject `thinking: {type: "disabled"}` on every host (Opus 5.5, Sonnet 5.5, Fable 5.x),
 * but most other hosts' entries list no toggle on any Claude model (#12429). Hosts built from
 * models.dev name Anthropic's entry in `canonical_id`. Vercel's gateway, which has no thinking
 * metadata of its own, spells Anthropic's id dotted, `anthropic/`-prefixed, and with `-batch` or
 * `-fast` variants.
 */
function cannotTurnThinkingOff(model: ChatModel, ctx: ProviderContext): boolean {
	const canonicalId = ctx.modelsDevSource(model)?.canonicalId ?? `anthropic/${anthropicModelId(model.id)}`;
	if (!canonicalId.startsWith("anthropic/")) return false;
	const entry = ctx.sources.modelsDev.anthropic?.models?.[canonicalId.slice("anthropic/".length)];
	const options = entry && normalizeModelsDevModel(entry).reasoningOptions;
	return options !== undefined && !options.some((option) => option.type === "toggle");
}

function anthropicModelId(modelId: string): string {
	return stripPrefix(modelId)
		.replace(/[-:](?:batch|fast)$/, "")
		.replace(/(\d)\.(\d)/g, "$1-$2");
}

/** models.dev may list Opus 5.5, Sonnet 5.5, and Haiku 5.5 before their effort metadata is complete. */
export const CLAUDE_55_THINKING_LEVELS: ThinkingLevelMap = {
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};
