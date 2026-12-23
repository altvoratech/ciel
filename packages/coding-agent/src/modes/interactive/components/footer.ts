import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { type Component, truncateToWidth, unicodeTreeSymbols, visibleWidth } from "@earendil-works/pi-tui";
import { APP_TITLE } from "../../../config.ts";
import { type RequestProgress, requestProgress } from "../../../core/diagnostics/request-metrics.ts";
import { addUsageToTotals, createUsageTotals, type UsageTotals } from "../../../core/diagnostics/usage-totals.ts";
import type { ContextUsage } from "../../../core/extensions/types.ts";
import type { AgentSession } from "../../../core/session/agent-session.ts";
import { modeEntry } from "../../../core/session/modes/ciel-mode.ts";
import type { SessionEntry } from "../../../core/session/session-manager.ts";
import { areExperimentalFeaturesEnabled } from "../../../core/settings/experimental.ts";
import type { ReadonlyFooterDataProvider } from "../../../core/terminal/footer-data-provider.ts";
import { formatTokens } from "../../../core/tools/render-utils.ts";
import type { LiveRun } from "../live-run.ts";
import { theme } from "../theme/theme.ts";
import type { BorderTitle } from "./custom-editor.ts";

/**
 * Sanitize text for display in a single-line status.
 * Removes newlines, tabs, carriage returns, and other control characters.
 */
function sanitizeStatusText(text: string): string {
	// Replace newlines, tabs, carriage returns with space, then collapse multiple spaces
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

export { formatTokens };

/** How long a notice stays in the status slot. */
const NOTICE_MS = 4000;

/** A compact Ciel context gauge: filled cells follow usage, the rest stays as a quiet rule. */
export function formatContextMeter(percent: number | null | undefined, cells: number): string {
	const width = Math.max(1, Math.floor(cells));
	const clamped = percent === null || percent === undefined ? 0 : Math.max(0, Math.min(100, percent));
	let filled = Math.round((clamped / 100) * width);
	if (percent !== null && percent !== undefined && percent > 0 && filled === 0) filled = 1;
	const tone =
		percent !== null && percent !== undefined && percent > 90
			? "error"
			: percent !== null && percent !== undefined && percent > 70
				? "warning"
				: "accent";
	return theme.fg(tone, "━".repeat(filled)) + theme.fg("borderMuted", "─".repeat(Math.max(0, width - filled)));
}

export function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;

	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));

	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

interface SessionStats {
	session: AgentSession;
	sessionId: string;
	leafId: string | null;
	entryCount: number;
	limitsModel: unknown;
	usageTotals: UsageTotals;
	latestCacheHitRate: number | undefined;
	contextUsage: ContextUsage | undefined;
	request?: RequestProgress;
}

// Follow parents, not append order: switching branches must not attribute a sibling's work to this request.
function currentRequest(session: AgentSession, leafId: string | null): RequestProgress | undefined {
	const manager = session.sessionManager;
	const path: SessionEntry[] = [];
	for (let id = leafId; id; ) {
		const entry = manager.getEntry(id);
		if (!entry) break;
		path.push(entry);
		if (entry.type === "message" && entry.message.role === "user") return requestProgress(path.reverse());
		id = entry.parentId;
	}
	return undefined;
}

/**
 * Footer component that shows pwd, token stats, and context usage.
 * Computes token/context stats from session, gets git branch and extension statuses from provider.
 */
export class FooterComponent implements Component {
	private autoCompactEnabled = true;
	private session: AgentSession;
	private footerData: ReadonlyFooterDataProvider;
	private sessionStats?: SessionStats;
	private readonly live?: LiveRun;
	private readonly requestRender?: () => void;
	private clock?: NodeJS.Timeout;
	private notice?: { text: string; timer: NodeJS.Timeout };
	private titleInBorder = false;

	constructor(
		session: AgentSession,
		footerData: ReadonlyFooterDataProvider,
		live?: LiveRun,
		requestRender?: () => void,
	) {
		this.session = session;
		this.footerData = footerData;
		this.live = live;
		this.requestRender = requestRender;
	}

	setSession(session: AgentSession): void {
		this.session = session;
	}

	setAutoCompactEnabled(enabled: boolean): void {
		this.autoCompactEnabled = enabled;
	}

	/** While the editor draws {@link borderTitle} in its top border, the status row leaves out the brand and mode. */
	setTitleInBorder(shown: boolean): void {
		this.titleInBorder = shown;
	}

	/** The brand and project on the left of the editor's top border, the mode on the right. */
	borderTitle(): BorderTitle {
		const cwd = this.session.sessionManager.getCwd();
		const project = theme.fg("accent", sanitizeStatusText(basename(cwd) || cwd));
		const brand = `${theme.fg("accent", ">_")} ${theme.bold(theme.fg("text", APP_TITLE))}`;
		const mode = this.footerData.getExtensionStatuses().get(modeEntry);
		const modeText = mode ? sanitizeStatusText(mode) : "";
		return {
			left: [`${brand} ${theme.fg("dim", "·")} ${project}`, project],
			// Narrower borders drop trailing segments first, so the plan count outlasts the instructions profile.
			right: modeText
				.split(" · ")
				.map((_, i, parts) => parts.slice(0, parts.length - i).join(" · "))
				.filter(Boolean)
				.map((text) => theme.fg("accent", text)),
		};
	}

	/**
	 * No-op: git branch caching now handled by provider.
	 * Kept for compatibility with existing call sites in interactive-mode.
	 */
	invalidate(): void {
		// No-op: git branch is cached/invalidated by provider
	}

	dispose(): void {
		clearTimeout(this.clock);
		this.clock = undefined;
		clearTimeout(this.notice?.timer);
		this.notice = undefined;
	}

	/** A short confirmation in the status slot, cleared after {@link NOTICE_MS}. A newer notice replaces it. */
	showNotice(text: string): void {
		clearTimeout(this.notice?.timer);
		const timer = setTimeout(() => {
			this.notice = undefined;
			this.requestRender?.();
		}, NOTICE_MS).unref();
		this.notice = { text: sanitizeStatusText(text), timer };
	}

	/**
	 * Usage totals and context usage scan the whole session, and the footer renders on every frame.
	 * Entries are append-only and every append moves the leaf, so the results only change with the
	 * session, leaf, entry count, or the model whose context window applies.
	 */
	private getSessionStats(): SessionStats {
		const sessionManager = this.session.sessionManager;
		const entryCount = sessionManager.getEntryCount();
		const sessionId = sessionManager.getSessionId();
		const leafId = sessionManager.getLeafId();
		const limitsModel = this.session.routedModel?.model ?? this.session.model;
		const cached = this.sessionStats;
		if (
			cached &&
			cached.session === this.session &&
			cached.sessionId === sessionId &&
			cached.leafId === leafId &&
			cached.entryCount === entryCount &&
			cached.limitsModel === limitsModel
		) {
			return cached;
		}

		// Calculate cumulative usage from ALL session entries (not just post-compaction messages)
		const usageTotals = createUsageTotals();
		let latestCacheHitRate: number | undefined;

		for (const entry of sessionManager.getEntries()) {
			if (entry.type === "usage") {
				addUsageToTotals(usageTotals, entry.usage);
			} else if (entry.type === "message" && entry.message.role === "assistant") {
				addUsageToTotals(usageTotals, entry.message.usage);

				const latestPromptTokens =
					entry.message.usage.input + entry.message.usage.cacheRead + entry.message.usage.cacheWrite;
				latestCacheHitRate =
					latestPromptTokens > 0 ? (entry.message.usage.cacheRead / latestPromptTokens) * 100 : undefined;
			} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
				addUsageToTotals(usageTotals, entry.message.usage);
			} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
				addUsageToTotals(usageTotals, entry.usage);
			}
		}

		// Calculate context usage from session (handles compaction correctly).
		// After compaction, tokens are unknown until the next LLM response.
		const contextUsage = this.session.getContextUsage();
		this.sessionStats = {
			session: this.session,
			sessionId,
			leafId,
			entryCount,
			limitsModel,
			usageTotals,
			latestCacheHitRate,
			contextUsage,
			request: currentRequest(this.session, leafId),
		};
		return this.sessionStats;
	}

	render(width: number): string[] {
		const state = this.session.state;
		const { usageTotals, latestCacheHitRate, contextUsage, request } = this.getSessionStats();
		const contextWindow = contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0;
		const contextPercentValue = contextUsage?.percent ?? 0;
		const contextPercent = contextUsage?.percent !== null ? contextPercentValue.toFixed(1) : "?";

		// Replace home directory with ~
		let pwd = formatCwdForFooter(this.session.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);

		// Add git branch if available
		const branch = this.footerData.getGitBranch();
		if (branch) {
			pwd = `${pwd} (${branch})`;
		}

		// Add session name if set
		const sessionName = this.session.sessionManager.getSessionName();
		if (sessionName) {
			pwd = `${pwd} • ${sessionName}`;
		}

		// Build stats line
		const statsParts = [];
		const estimate = this.live?.estimatedTokens;
		if (usageTotals.input) statsParts.push(`↑${formatTokens(usageTotals.input)}`);
		if (usageTotals.output) statsParts.push(`↓${formatTokens(usageTotals.output)}`);
		if (usageTotals.cacheRead) statsParts.push(`R${formatTokens(usageTotals.cacheRead)}`);
		if (usageTotals.cacheWrite) statsParts.push(`W${formatTokens(usageTotals.cacheWrite)}`);
		if ((usageTotals.cacheRead > 0 || usageTotals.cacheWrite > 0) && latestCacheHitRate !== undefined) {
			statsParts.push(`CH${latestCacheHitRate.toFixed(1)}%`);
		}

		// Kimi Coding is subscription-backed despite using API-key authentication.
		const usingSubscription = state.model
			? state.model.provider === "kimi-coding" || this.session.modelRuntime.isUsingSubscription(state.model.provider)
			: false;
		if (usageTotals.cost || usingSubscription) {
			const costStr = `$${usageTotals.cost.toFixed(3)}${usingSubscription ? " (sub)" : ""}`;
			statsParts.unshift(costStr);
		}

		// Colorize context percentage based on usage
		let contextPercentStr: string;
		const autoIndicator = this.autoCompactEnabled ? " (auto)" : "";
		const contextPercentDisplay =
			contextPercent === "?"
				? `?/${formatTokens(contextWindow)}${autoIndicator}`
				: `${contextPercent}%/${formatTokens(contextWindow)}${autoIndicator}`;
		if (contextPercentValue > 90) {
			contextPercentStr = theme.fg("error", contextPercentDisplay);
		} else if (contextPercentValue > 70) {
			contextPercentStr = theme.fg("warning", contextPercentDisplay);
		} else {
			contextPercentStr = contextPercentDisplay;
		}
		let statsLeft = `ctx ${contextPercentStr}`;
		if (estimate) statsLeft += ` ${theme.fg("accent", `+~${formatTokens(estimate)}`)}`;
		if (areExperimentalFeaturesEnabled()) {
			statsParts.push(`${theme.fg("dim", "•")} ${theme.bold(theme.fg("warning", "xp"))}`);
		}

		// Add model name on the right side, plus thinking level if model supports it
		const modelName = state.model?.id || "no-model";

		// Calculate available space for padding (minimum 2 spaces between stats and model)
		const minPadding = 2;

		// Add thinking level indicator if model supports reasoning
		let rightSideWithoutProvider = modelName;
		if (state.model?.reasoning) {
			const thinkingLevel = state.thinkingLevel || "off";
			rightSideWithoutProvider =
				thinkingLevel === "off" ? `${modelName} • thinking off` : `${modelName} • ${thinkingLevel}`;
		}
		// A virtual model routes each request; show where the latest response went.
		const routed = this.session.routedModel;
		if (routed) {
			const level = routed.thinkingLevel ? ` • ${routed.thinkingLevel}` : "";
			rightSideWithoutProvider += ` → ${routed.model.id}${level}`;
		}

		// Keep context and the streaming estimate, then fit complete counters alongside the model.
		const room = width - minPadding - visibleWidth(rightSideWithoutProvider);
		let statsLeftWidth = visibleWidth(statsLeft);
		let counters = "";
		// Reserve a readable meter before filling the remaining cells with optional counters.
		const meterReserve = room - statsLeftWidth >= 8 ? 8 : 0;
		for (const field of statsParts) {
			const fieldWidth = 1 + visibleWidth(field);
			if (statsLeftWidth + fieldWidth + meterReserve > room) break;
			counters += ` ${field}`;
			statsLeftWidth += fieldWidth;
		}
		if (statsLeftWidth > width) {
			statsLeft = truncateToWidth(statsLeft, width, "…");
			statsLeftWidth = visibleWidth(statsLeft);
		}

		// Prepend the provider in parentheses if there are multiple providers and there's enough room
		let rightSide = rightSideWithoutProvider;
		if (this.footerData.getAvailableProviderCount() > 1 && state.model) {
			rightSide = `(${state.model.provider}) ${rightSideWithoutProvider}`;
			if (statsLeftWidth + minPadding + meterReserve + visibleWidth(rightSide) > width) {
				// Too wide, fall back
				rightSide = rightSideWithoutProvider;
			}
		}

		let gauge = "";
		const roomForGauge = width - statsLeftWidth - minPadding - visibleWidth(rightSide) - 2;
		if (roomForGauge >= 6) {
			const cells = Math.min(16, roomForGauge);
			gauge = ` ${formatContextMeter(contextUsage?.percent, cells)} `;
		}
		const gaugeWidth = visibleWidth(gauge);
		const model = truncateToWidth(rightSide, Math.max(0, width - statsLeftWidth - gaugeWidth - minPadding), "…");
		const gap = " ".repeat(Math.max(0, width - statsLeftWidth - gaugeWidth - visibleWidth(model)));
		const statsLine =
			theme.fg("muted", statsLeft) + gauge + theme.fg("dim", counters) + gap + theme.fg("text", model);

		const extensionStatuses = this.footerData.getExtensionStatuses();
		const mode = extensionStatuses.get(modeEntry);
		const status = this.live?.status();
		// Animated spinners already redraw frequently. Fall back to one tick after a quiet second.
		if (status?.timed && this.requestRender) {
			if (this.clock) this.clock.refresh();
			else this.clock = setTimeout(this.requestRender, 1000).unref();
		} else if (this.clock) {
			clearTimeout(this.clock);
			this.clock = undefined;
		}
		const modeText = mode && !this.titleInBorder ? sanitizeStatusText(mode) : "";
		const shortMode = modeText.split(" · ", 1)[0];
		const reserve = shortMode && width >= visibleWidth(shortMode) + 10 ? visibleWidth(shortMode) + 2 : 0;
		const indicator =
			status && width >= 55
				? `${status.timed ? unicodeTreeSymbols.status.running : unicodeTreeSymbols.status.pending} `
				: "";
		// A wait for the user (approval, answer, sign-in) outranks a notice.
		const notice = this.notice && status?.color !== "warning" ? this.notice.text : undefined;
		const right = notice
			? truncateToWidth(theme.fg("accent", notice), width - reserve, "…")
			: status
				? truncateToWidth(theme.fg(status.color, indicator + status.text), width - reserve, "…")
				: "";
		const available = Math.max(0, width - visibleWidth(right) - (right ? 2 : 0));
		const brand =
			!this.titleInBorder && width >= 55
				? `${theme.fg("accent", " >_")} ${theme.bold(theme.fg("text", APP_TITLE))}  `
				: "";
		// A finished request has its summary line in the transcript; the footer only follows one that runs.
		const running = request && request.calls > 0 && !this.session.isIdle ? request : undefined;
		const parts: string[] = [];
		if (running) {
			const { calls, errors, tools, cost } = running;
			parts.push(`Request: ${calls} ${calls === 1 ? "call" : "calls"}`);
			if (errors) parts.push(theme.fg("error", `${errors} ${errors === 1 ? "error" : "errors"}`));
			if (cost > 0) parts.push(`$${cost.toFixed(3)}`);
			parts.push(theme.fg("dim", tools.replace(/[\p{Cc}\p{Cf}]/gu, "")));
		}
		// Keep the mode and request counts ahead of instruction labels and long tool lists.
		const counts = parts.slice(0, running?.errors ? 2 : 1).join(" · ");
		const prefix = visibleWidth(`${brand}${modeText}  ${counts}`) <= available ? modeText : shortMode;
		let left = brand + (prefix ? theme.fg("accent", prefix) : "");
		if (visibleWidth(left) > available) left = truncateToWidth(theme.fg("accent", shortMode), available, "…");
		for (const [index, part] of parts.entries()) {
			const next = left + (index ? " · " : left ? "  " : "") + part;
			if (visibleWidth(next) > available) break;
			left = next;
		}
		const pathRoom = available - visibleWidth(left) - (left ? 2 : 0);
		if (pathRoom >= (running ? visibleWidth(pwd) : 5)) {
			left += (left ? "  " : "") + theme.fg("dim", truncateToWidth(pwd, pathRoom, "…"));
		}
		const padding = right ? " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right))) : "";
		const lines = [left + padding + right, statsLine];

		// Add extension statuses on a single line, sorted by key alphabetically
		if (extensionStatuses.size > Number(extensionStatuses.has(modeEntry))) {
			const sortedStatuses = Array.from(extensionStatuses.entries())
				.filter(([key]) => key !== modeEntry)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([, text]) => sanitizeStatusText(text));
			const statusLine = sortedStatuses.join(" ");
			// Truncate to terminal width with dim ellipsis for consistency with footer style
			lines.push(truncateToWidth(statusLine, width, theme.fg("dim", "...")));
		}

		return lines;
	}
}
