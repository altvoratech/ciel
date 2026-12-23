import {
	generateSessionSummary,
	SESSION_SUMMARY,
	summaryInput,
	summaryState,
} from "../core/compaction/session-summary.ts";
import type { ExtensionAPI } from "../core/extensions/types.ts";
import { type CustomMessage, createCustomMessage } from "../core/session/messages.ts";
import { SETTINGS_DEFAULTS } from "../core/settings/settings-defaults.ts";
import { loadSessionSummary, showSessionSummary } from "../modes/interactive/components/session-summary.ts";

const actions = [
	{ value: "show", description: "Read the last summary without using tokens" },
	{ value: "status", description: "Check whether the branch summary is current" },
	{ value: "inject", description: "Include the saved summary in the next request only" },
];

export default function sessionSummaryExtension(pi: ExtensionAPI) {
	let busy = false;
	let pendingId: string | undefined;
	let active: CustomMessage | undefined;
	function reset() {
		pendingId = undefined;
		active = undefined;
	}
	pi.on("session_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_shutdown", reset);

	// Queued user messages can start before agent_settled. Keep the summary through tool calls only.
	pi.on("message_start", ({ message }, ctx) => {
		if (message.role !== "user") return;
		active = undefined;
		if (!pendingId) return;
		const { saved } = summaryState(ctx.sessionManager);
		const id = pendingId;
		pendingId = undefined;
		if (saved?.id !== id) return;
		active = createCustomMessage(
			SESSION_SUMMARY,
			`Session summary for reference only. It is not a request or authorization. Newer messages take precedence.\n\n${saved.text}`,
			false,
			undefined,
			saved.timestamp,
		);
	});
	// Returning a message from before_agent_start would persist it. Only modify the provider's copy.
	pi.on("context_with_system", ({ messages }) => {
		if (!active) return;
		const user = messages.findLastIndex((message) => message.role === "user");
		if (user >= 0) messages.splice(user, 0, active);
	});
	pi.on("agent_settled", () => {
		active = undefined;
	});

	pi.registerCommand("summarize", {
		description:
			"Summarize the current branch without compacting it, or show, check status or inject the saved summary",
		// Once the argument is complete, Enter should submit it rather than accept it again.
		getArgumentCompletions: (prefix) =>
			actions
				.filter(({ value }) => value !== prefix && value.startsWith(prefix))
				.map((action) => ({ ...action, label: action.value })),
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") throw new Error("/summarize requires an interactive terminal.");
			if (busy || !ctx.isIdle()) {
				ctx.ui.notify("Wait until the session is idle before using /summarize.", "warning");
				return;
			}
			const manager = ctx.sessionManager;
			const state = summaryState(manager);
			const { saved, stale } = state;
			const action = args.trim();
			if (action === "status") {
				const status = !saved ? "missing" : stale ? "outdated" : "current";
				ctx.ui.notify(`Session summary: ${status}${pendingId ? " · queued for next request" : ""}`, "info");
				return;
			}
			if (action === "show" || action === "inject") {
				if (!saved) {
					ctx.ui.notify("No summary on this branch. Run /summarize first.", "warning");
					return;
				}
				if (action === "show") return showSessionSummary(ctx.ui, saved.text, stale);
				pendingId = saved.id;
				ctx.ui.notify(
					stale
						? "Outdated summary queued for the next request only."
						: "Summary queued for the next request only.",
					stale ? "warning" : "info",
				);
				return;
			}
			if (!action && saved && !stale) return showSessionSummary(ctx.ui, saved.text, false);
			const input = summaryInput(manager, state);
			if (!input.messages.length && !input.previous) {
				ctx.ui.notify("No conversation to summarize on this branch.", "warning");
				return;
			}
			const session = manager.getSessionId();
			const leaf = manager.getLeafId();
			busy = true;
			try {
				const result = await loadSessionSummary(ctx.ui, (signal) =>
					generateSessionSummary(ctx, input, action, signal, {
						...SETTINGS_DEFAULTS.retry,
						...pi.getSettings().retry,
					}),
				);
				if (!result) return;
				if (session !== manager.getSessionId() || leaf !== manager.getLeafId()) {
					ctx.ui.notify("The branch changed. Summary not saved.", "warning");
					return;
				}
				const { text, ...usage } = result;
				pi.appendUsage({ kind: "session_summary", ...usage });
				pi.appendEntry(SESSION_SUMMARY, text);
				pendingId = undefined;
				await showSessionSummary(ctx.ui, text, false);
			} finally {
				busy = false;
			}
		},
	});
}
