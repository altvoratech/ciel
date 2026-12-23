// Transient terminal progress. Keep counts, never streamed content, dialog titles or commands.
import type { ProgramStatus } from "@earendil-works/pi-tui";
import { bashTimeoutSeconds } from "../../core/execution/executor.ts";
import type { AgentSessionEvent } from "../../core/session/agent-session.ts";
import { formatTokens } from "./components/footer.ts";

interface ToolClock {
	name: string;
	start: number;
	limit?: number;
}

function elapsed(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function bashLimit(args: unknown): number {
	// The tool start event precedes argument validation.
	if (args && typeof args === "object" && "timeout" in args && typeof args.timeout === "number") return args.timeout;
	return bashTimeoutSeconds();
}

export class LiveRun {
	private readonly tools = new Map<string, ToolClock>();
	private readonly warnMs = Number(process.env.CIEL_STALL_WARN_MS ?? 45_000);
	private start = 0;
	private lastUpdate = 0;
	private phase: "idle" | "waiting" | "thinking" | "writing" | "preparing" | "finishing" | "retry" = "idle";
	private compacting = false;
	private thinking = 0;
	private written = 0;
	private repeating = false;
	private blocked?: ProgramStatus["kind"];
	private permissionStart?: number;
	turn = 0;

	reset(): void {
		this.tools.clear();
		this.phase = "idle";
		this.compacting = false;
		this.turn = this.thinking = this.written = 0;
		this.blocked = undefined;
		this.permissionStart = undefined;
	}

	setBlocked(kind: ProgramStatus["kind"], now = Date.now()): void {
		if (kind === this.blocked) return;
		if (this.permissionStart !== undefined) {
			// The agent loop prepares the whole batch before starting any parallel calls.
			for (const tool of this.tools.values()) tool.start += now - Math.max(tool.start, this.permissionStart);
		}
		this.permissionStart = kind === "permission" ? now : undefined;
		this.blocked = kind;
		this.lastUpdate = now;
	}

	handleEvent(event: AgentSessionEvent, now = Date.now()): void {
		switch (event.type) {
			case "agent_start":
				this.tools.clear();
				this.start = this.lastUpdate = now;
				this.turn = 0;
				this.phase = "waiting";
				break;
			case "turn_start":
				this.repeating = false;
				this.turn++;
				this.lastUpdate = now;
				this.phase = "waiting";
				this.thinking = this.written = 0;
				break;
			case "ciel_thinking_loop":
				this.repeating = true;
				break;
			case "message_start":
				if (event.message.role === "assistant") this.lastUpdate = now;
				break;
			case "message_update": {
				this.lastUpdate = now;
				const part = event.assistantMessageEvent;
				if (part.type === "thinking_start" || part.type === "thinking_delta") {
					this.phase = "thinking";
					if (part.type === "thinking_delta") this.thinking += part.delta.length;
				} else if (part.type === "text_start" || part.type === "text_delta") {
					this.phase = "writing";
					if (part.type === "text_delta") this.written += part.delta.length;
				} else if (part.type === "toolcall_start" || part.type === "toolcall_delta") {
					this.phase = "preparing";
				}
				break;
			}
			case "message_end":
				if (event.message.role === "assistant") {
					this.phase = "finishing";
					this.thinking = this.written = 0;
				}
				break;
			case "tool_execution_start":
				this.tools.set(event.toolCallId, {
					name: event.toolName.replace(/[\p{Cc}\p{Cf}]/gu, ""),
					start: now,
					limit: event.toolName === "bash" ? bashLimit(event.args) : undefined,
				});
				break;
			case "tool_execution_end":
				this.tools.delete(event.toolCallId);
				break;
			case "compaction_start":
				// prepareRequest may compact between turn_start and the first provider event.
				this.compacting = true;
				break;
			case "compaction_end":
				this.compacting = false;
				this.lastUpdate = now;
				break;
			case "auto_retry_start":
				this.phase = "retry";
				break;
			case "agent_end":
			case "agent_settled":
				this.tools.clear();
				this.phase = "idle";
				this.thinking = this.written = 0;
				break;
		}
	}

	get estimatedTokens(): number {
		return Math.ceil((this.thinking + this.written) / 4);
	}

	status(now = Date.now()): { text: string; color: "warning" | "accent" | "dim"; timed?: true } {
		if (this.blocked) {
			const what = { permission: "approval", question: "an answer", auth: "sign-in" };
			return { text: `Waiting for ${what[this.blocked]}`, color: "warning" };
		}
		let current: ToolClock | undefined;
		for (const tool of this.tools.values()) current = tool;
		if (current) {
			const others = this.tools.size > 1 ? ` +${this.tools.size - 1}` : "";
			const limit = current.limit === undefined ? "" : ` / ${current.limit}s`;
			return {
				text: `${current.name}${others} · ${elapsed(now - current.start)}${limit}`,
				color: "accent",
				timed: true,
			};
		}
		if (this.compacting) return { text: "Compacting", color: "accent" };
		if (this.phase === "idle") return { text: "Ready", color: "dim" };
		if (this.phase === "retry") return { text: "Retrying", color: "warning" };
		const silence = now - this.lastUpdate;
		if (this.phase !== "finishing" && this.warnMs > 0 && silence >= this.warnMs)
			return { text: `No provider response for ${elapsed(silence)}`, color: "warning", timed: true };
		if (this.repeating && this.phase === "thinking")
			return { text: "Guardian · Repeated reasoning", color: "warning", timed: true };
		const label = {
			waiting: "Waiting for model",
			thinking: `Thinking ${formatTokens(this.thinking)}`,
			writing: `Writing ${formatTokens(this.written)}`,
			preparing: "Preparing call",
			finishing: "Finishing",
		}[this.phase];
		return { text: `${label} · ${elapsed(now - this.start)}`, color: "accent", timed: true };
	}
}
