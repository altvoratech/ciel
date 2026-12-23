import type { MarkdownTransformContext, MarkdownTransformer } from "../../../core/extensions/types.ts";
import { isPlanMarkdown, transformPlanMarkdown } from "../../../core/session/modes/ciel-plans.ts";

/** Applies extension Markdown transformers. `isStreaming` is read per transform, so a reused component sees a stream end. */
export function createMarkdownTransform(
	messageType: MarkdownTransformContext["messageType"],
	isStreaming: () => boolean,
	transformers: readonly MarkdownTransformer[],
	messageId?: string,
	timestamp?: string,
	isPlanContext?: () => boolean,
): (markdown: string, availableWidth: number) => string {
	return (markdown, availableWidth) => {
		const source =
			messageType === "assistant" && (isPlanContext ? isPlanContext() : true) && isPlanMarkdown(markdown)
				? transformPlanMarkdown(markdown, availableWidth)
				: markdown;
		return applyMarkdownTransformers(
			source,
			{ messageType, isStreaming: isStreaming(), availableWidth, messageId, timestamp },
			transformers,
		);
	};
}

function applyMarkdownTransformers(
	markdown: string,
	context: MarkdownTransformContext,
	transformers: readonly MarkdownTransformer[],
): string {
	let transformedMarkdown = markdown;
	for (const transformer of transformers) {
		try {
			const transformed = transformer(transformedMarkdown, context);
			if (typeof transformed === "string") {
				transformedMarkdown = transformed;
			}
		} catch {
			// Keep the current Markdown and continue with the next transformer.
		}
	}
	return transformedMarkdown;
}
