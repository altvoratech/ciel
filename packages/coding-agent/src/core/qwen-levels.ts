// Ciel aliases for the Qwen Token Plan gateways, before user model overrides.
import { type AnyModel, type Api, isModelType, type Model } from "@earendil-works/pi-ai";

export const qwenPlans = new Set([
	"qwen-token-plan",
	"qwen-token-plan-cn",
	"qwen-token-plan-individual",
	"qwen-token-plan-individual-cn",
]);

export function qwenLevels(model: AnyModel): AnyModel {
	if (!isModelType(model, "chat") || model.api !== "openai-completions" || !model.reasoning) return model;
	const id = model.id;
	// pi-ai already caps Qwen 3.6/3.7 and supports disabling 3.8. The 3.8
	// gateway rejects a budget alongside effort; only map its missing aliases.
	if (/^qwen3\.8-/.test(id)) {
		return { ...model, thinkingLevelMap: { ...model.thinkingLevelMap, minimal: "low", high: "xhigh", max: "xhigh" } };
	}
	const deepseek = /^deepseek-v4(?:\.1)?-/.test(id);
	const glm52 = id === "glm-5.2";
	if (!deepseek && !glm52 && id !== "glm-5.3" && id !== "glm-5.4") return model;
	const budget = glm52 || id === "deepseek-v4-flash-0731" || id === "deepseek-v4-pro";
	const levels: Model<Api>["thinkingLevelMap"] = {
		off: deepseek || glm52 ? "none" : null,
		minimal: "low",
		low: "low",
		medium: glm52 ? "medium" : "high",
		high: "high",
		xhigh: id === "deepseek-v4-flash-0731" || id === "deepseek-v4-pro-0813" ? "high" : "max",
		max: "max",
	};
	return {
		...model,
		thinkingLevelMap: levels,
		...(budget ? { compat: { ...model.compat, thinkingTokenBudgetField: "thinking_budget" as const } } : {}),
	};
}
