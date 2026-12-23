import { DEFAULT_SUMMARY_CHARS } from "../core/compaction/checkpoint.ts";
import { compact } from "../core/compaction/compaction.ts";
import type { ExtensionAPI, ExtensionUIContext } from "../core/extensions/types.ts";
import { SETTINGS_DEFAULTS } from "../core/settings/settings-defaults.ts";

async function reviewSummary(ui: ExtensionUIContext, draft: string, limit: number, signal: AbortSignal) {
	let text = draft;
	while (!signal.aborted) {
		const edited = await ui.editor(`Review compaction summary (${limit} characters max)`, text, { signal });
		if (edited === undefined || signal.aborted) return;
		text = edited.trim();
		if (text && text.length <= limit) {
			const apply = await ui.confirm(
				"Apply compaction?",
				`Use this summary (${text.length} characters) and keep recent messages?`,
				{ signal },
			);
			return apply && !signal.aborted ? text : undefined;
		}
		ui.notify(text ? `Summary exceeds ${limit} characters.` : "The summary cannot be empty.", "warning");
	}
}

/** Only opt-in operations need a hook. Ordinary compaction keeps the session's native model routing. */
export default function compactionExtension(pi: ExtensionAPI) {
	pi.registerFlag("compaction-model", {
		type: "string",
		description: "Use provider/model for compaction only (receives conversation history)",
	});
	pi.registerFlag("compaction-limit", {
		type: "string",
		description: `Maximum summary characters including file lists (default: ${DEFAULT_SUMMARY_CHARS}, minimum: 1024)`,
	});

	let reviewing = false;
	pi.registerCommand("compact-review", {
		description: "Review and edit a compaction summary before applying it",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") throw new Error("/compact-review requires an interactive terminal.");
			if (reviewing || !ctx.isIdle()) {
				ctx.ui.notify("Wait until the session is idle before reviewing a summary.", "warning");
				return;
			}
			reviewing = true;
			try {
				// The session owns cancellation, persistence, queueing and compaction error notices.
				await new Promise<void>((resolve) => {
					ctx.compact({
						customInstructions: args.trim() || undefined,
						onComplete: () => resolve(),
						onError: () => resolve(),
					});
				});
			} finally {
				reviewing = false;
			}
		},
	});

	pi.on("session_before_compact", async (event, ctx) => {
		const review = reviewing && event.reason === "manual";
		const selected = pi.getFlag("compaction-model");
		const limit = pi.getFlag("compaction-limit");
		if (!review && selected === undefined && limit === undefined) return;

		const { preparation, customInstructions, signal } = event;
		try {
			const maxChars = limit === undefined ? DEFAULT_SUMMARY_CHARS : Number(limit);
			let model = ctx.model;
			if (selected !== undefined) {
				const name = String(selected);
				const slash = name.indexOf("/");
				if (slash < 1 || slash === name.length - 1) throw new Error("Use --compaction-model provider/model.");
				model = ctx.modelRegistry.find(name.slice(0, slash), name.slice(slash + 1));
			}
			if (!model) throw new Error(`Compaction model not found: ${selected}`);

			const result = await compact(
				preparation,
				model,
				undefined,
				undefined,
				customInstructions,
				signal,
				ctx.thinkingLevel,
				(target, context, options) => ctx.modelRegistry.streamSimple(target, context, options),
				undefined,
				{ ...SETTINGS_DEFAULTS.retry, ...pi.getSettings().retry },
				undefined,
				undefined,
				maxChars,
			);
			if (review) {
				let edited: string | undefined;
				try {
					edited = await reviewSummary(ctx.ui, result.summary, maxChars, signal);
				} finally {
					// Accepted drafts carry usage in the compaction entry. A discarded draft has no such entry.
					if (!edited && result.usage) {
						pi.appendUsage({
							kind: "compaction_preview",
							provider: model.provider,
							model: model.id,
							usage: result.usage,
						});
					}
				}
				if (!edited) return { cancel: true };
				if (edited !== result.summary) {
					result.summary = edited;
					result.details = undefined;
				}
			}
			const details = result.details && { ...result.details, source: "ciel-compaction" };
			return { compaction: { ...result, details } };
		} catch (error) {
			// Throwing from a hook would fall through to automatic persistence without review.
			if (!signal.aborted) ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			return { cancel: true };
		}
	});
}
