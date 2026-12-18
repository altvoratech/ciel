import { isAbsolute, relative, resolve, sep } from "node:path";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentSession } from "../../../core/agent-session.ts";
import { modeEntry } from "../../../core/ciel-mode.ts";
import { areExperimentalFeaturesEnabled } from "../../../core/experimental.ts";
import type { ContextUsage } from "../../../core/extensions/types.ts";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import { formatTokens, formatToolDuration } from "../../../core/tools/render-utils.ts";
import { addUsageToTotals, createUsageTotals, type UsageTotals } from "../../../core/usage-totals.ts";
import type { LiveRun } from "../live-run.ts";
import { theme } from "../theme/theme.ts";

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
	request?: RequestStats;
}

interface RequestStats {
	calls: number;
	errors: number;
	tools: string;
	durationMs: number;
	cost: number;
}

// Follow parents, not append order: switching branches must not attribute a sibling's work to this request.
function lastRequest(session: AgentSession, leafId: string | null): RequestStats | undefined {
	const manager = session.sessionManager;
	const counts = new Map<string, number>();
	let calls = 0;
	let errors = 0;
	let cost = 0;
	let last: string | undefined;
	let id = leafId;
	while (id) {
		const entry = manager.getEntry(id);
		if (!entry) break;
		id = entry.parentId;
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "user") {
			if (!calls || !last) return undefined;
			const tools = Array.from(counts, ([name, n]) => (n > 1 ? `${name} ×${n}` : name))
				.reverse()
				.join(", ");
			return { calls, errors, tools, cost, durationMs: Date.parse(last) - Date.parse(entry.timestamp) };
		}
		if (message.role === "toolResult") {
			calls++;
			if (message.isError) errors++;
			counts.set(message.toolName, (counts.get(message.toolName) ?? 0) + 1);
		}
		if (message.role === "assistant" || message.role === "toolResult") {
			last ??= entry.timestamp;
			cost += message.usage?.cost.total ?? 0;
		}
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
			request: lastRequest(this.session, leafId),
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
		// Reserve a readable meter before filling the remaining cells with optional counters.
		const meterReserve = room - statsLeftWidth >= 8 ? 8 : 0;
		for (const field of statsParts) {
			const fieldWidth = 1 + visibleWidth(field);
			if (statsLeftWidth + fieldWidth + meterReserve > room) break;
			statsLeft += ` ${field}`;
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
		const statsLine = theme.fg("dim", statsLeft) + gauge + gap + theme.fg("text", model);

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
		const modeText = mode ? sanitizeStatusText(mode) : "";
		const shortMode = modeText.split(" · ", 1)[0];
		const reserve = shortMode && width >= visibleWidth(shortMode) + 10 ? visibleWidth(shortMode) + 2 : 0;
		const right = status ? truncateToWidth(theme.fg(status.color, status.text), width - reserve, "…") : "";
		const available = Math.max(0, width - visibleWidth(right) - (right ? 2 : 0));
		const brand = width >= 78 ? `${theme.fg("accent", " >_")} ${theme.bold(theme.fg("text", "Ciel"))}  ` : "";
		const parts: string[] = [];
		if (request) {
			const { calls, errors, tools, durationMs, cost } = request;
			parts.push(`Pedido: ${calls} ${calls === 1 ? "chamada" : "chamadas"}`);
			if (errors) parts.push(theme.fg("error", `${errors} ${errors === 1 ? "erro" : "erros"}`));
			if (this.session.isIdle && durationMs >= 0) parts.push(formatToolDuration(durationMs));
			if (cost > 0) parts.push(`~$${cost.toFixed(3)}`);
			parts.push(theme.fg("dim", tools.replace(/[\p{Cc}\p{Cf}]/gu, "")));
		}
		// Keep the mode and request counts ahead of instruction labels and long tool lists.
		const counts = parts.slice(0, request?.errors ? 2 : 1).join(" · ");
		const prefix = visibleWidth(`${brand}${modeText}  ${counts}`) <= available ? modeText : shortMode;
		let left = brand + (prefix ? theme.fg("accent", prefix) : "");
		if (visibleWidth(left) > available) left = truncateToWidth(theme.fg("accent", shortMode), available, "…");
		for (const [index, part] of parts.entries()) {
			const next = left + (index ? " · " : left ? "  " : "") + part;
			if (visibleWidth(next) > available) break;
			left = next;
		}
		const pathRoom = available - visibleWidth(left) - (left ? 2 : 0);
		if (pathRoom >= (request ? visibleWidth(pwd) : 5)) {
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
