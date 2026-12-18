import { Container, type TuiMouseEvent, treePrefix, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatToolDuration } from "../../../core/tools/render-utils.ts";
import { theme } from "../theme/theme.ts";
import { getTreeTheme } from "../theme/tree.ts";
import { keyText } from "./keybinding-hints.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";
import { frameLines } from "./tool-frame.ts";

/** Narrower groups keep a plain heading line instead of a box. */
const MIN_FRAME_WIDTH = 8;

export type ToolGroupKind = "read" | "search";

const LABELS: Record<ToolGroupKind, string> = {
	read: "Read",
	search: "Search",
};

/** Consecutive read/list and search calls share one compact heading. */
export function toolGroupKind(toolName: string): ToolGroupKind | undefined {
	if (toolName === "read" || toolName === "ls") return "read";
	if (toolName === "grep" || toolName === "find") return "search";
	return undefined;
}

export class ToolGroupComponent extends Container {
	readonly kind: ToolGroupKind;
	private childBounds: { height: number; indent: number; width: number }[] = [];
	private showHint = true;
	private outputPad: number;

	constructor(kind: ToolGroupKind, outputPad = 1) {
		super();
		this.kind = kind;
		this.outputPad = outputPad;
	}

	/** The group keeps the same side margin as messages and other tool blocks. */
	setOutputPad(outputPad: number): void {
		this.outputPad = outputPad;
		for (const tool of this.children as ToolExecutionComponent[]) tool.setOutputPad(outputPad);
	}

	addTool(tool: ToolExecutionComponent): void {
		this.addChild(tool);
	}

	removeTool(tool: ToolExecutionComponent): void {
		this.removeChild(tool);
	}

	/** The expansion hint is shown once, on the newest group; older ones keep the shortcut and clicks. */
	setHint(show: boolean): void {
		this.showHint = show;
	}

	setExpanded(expanded: boolean): void {
		for (const tool of this.children as ToolExecutionComponent[]) {
			tool.setExpanded(expanded);
		}
	}

	override render(outerWidth: number): string[] {
		const tools = this.children as ToolExecutionComponent[];
		this.childBounds = [];
		if (tools.length === 0 || outerWidth < 1) return [];
		const pad = Math.min(this.outputPad, Math.max(0, Math.floor((outerWidth - 1) / 2)));
		const width = outerWidth - pad * 2;
		let totalDuration = 0;
		let running = false;
		let failed = false;
		for (const tool of tools) {
			if (tool.isPending()) running = true;
			if (tool.isError()) failed = true;
			const duration = tool.getDurationMs();
			if (duration !== undefined) totalDuration += duration;
		}
		const duration =
			!running && totalDuration > 0
				? ` · ${totalDuration < 1000 ? `${Math.round(totalDuration)} ms` : formatToolDuration(totalDuration)}`
				: "";
		const title = theme.fg("accent", theme.bold(`${LABELS[this.kind]} (${tools.length})${duration}`));
		const framed = width >= MIN_FRAME_WIDTH;
		// The rails take two columns on each side; the rows keep the group's tree prefixes inside them.
		const inner = framed ? width - 4 : width;
		const rows: string[] = [];
		const treeTheme = getTreeTheme(theme);
		for (const [index, tool] of tools.entries()) {
			const prefix = treePrefix(treeTheme, index === tools.length - 1);
			const indent = inner > prefix.width ? prefix.width : 0;
			const childLines = tool.render(inner - indent);
			this.childBounds.push({
				height: childLines.length,
				indent: pad + (framed ? 2 : 0) + indent,
				width: Math.max(1, inner - indent),
			});
			for (const [i, line] of childLines.entries()) {
				rows.push(indent ? (i === 0 ? prefix.first : prefix.continuation) + line : line);
			}
		}
		let lines: string[];
		if (framed) {
			// The hint only takes the room the title leaves; the title always comes first.
			const hint = this.showHint && !running ? `${keyText("app.tools.expand")} to expand` : "";
			const right = hint && visibleWidth(title) + visibleWidth(hint) + 8 <= width ? theme.fg("dim", hint) : "";
			const status = running ? "toolPendingBg" : failed ? "toolErrorBg" : "toolSuccessBg";
			lines = frameLines([rows], width, {
				title,
				right,
				border: (text) => theme.fg("border", text),
				bg: (text) => theme.bg(status, text),
			});
		} else {
			lines = [truncateToWidth(title, width, "…"), ...rows];
		}
		if (pad === 0) return lines;
		const margin = " ".repeat(pad);
		return lines.map((line) => margin + line + margin);
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		let row = 1;
		const tools = this.children as ToolExecutionComponent[];
		for (let index = 0; index < tools.length; index++) {
			const bounds = this.childBounds[index];
			if (!bounds) break;
			const { height, indent, width } = bounds;
			if (event.y >= row && event.y < row + height) {
				if (event.x < indent || event.x >= indent + width) return undefined;
				return tools[index]?.handleMouse({ ...event, x: event.x - indent, y: event.y - row, width, height });
			}
			row += height;
		}
		return undefined;
	}
}
