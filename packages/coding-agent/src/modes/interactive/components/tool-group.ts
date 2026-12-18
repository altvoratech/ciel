import { Container, type TuiMouseEvent, treePrefix, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatToolDuration } from "../../../core/tools/render-utils.ts";
import { theme } from "../theme/theme.ts";
import { getTreeTheme } from "../theme/tree.ts";
import { keyText } from "./keybinding-hints.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";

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
	private childBounds: { height: number; indent: number }[] = [];
	private showHint = true;
	private outputPad: number;
	private renderedPad = 0;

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
		this.renderedPad = 0;
		if (tools.length === 0 || outerWidth < 1) return [];
		const pad = Math.min(this.outputPad, Math.max(0, Math.floor((outerWidth - 1) / 2)));
		const width = outerWidth - pad * 2;
		this.renderedPad = pad;
		let totalDuration = 0;
		let running = false;
		for (const tool of tools) {
			if (tool.isPending()) running = true;
			const duration = tool.getDurationMs();
			if (duration !== undefined) totalDuration += duration;
		}
		const duration =
			!running && totalDuration > 0
				? ` · ${totalDuration < 1000 ? `${Math.round(totalDuration)} ms` : formatToolDuration(totalDuration)}`
				: "";
		const title = `${LABELS[this.kind]} (${tools.length})${duration}`;
		const shown = truncateToWidth(title, Math.max(1, width - 4), "…");
		const fill = Math.max(0, width - 3 - visibleWidth(shown));
		const hint = this.showHint && !running ? ` ${keyText("app.tools.expand")} to expand` : "";
		const suffix = hint && fill >= visibleWidth(hint) + 4 ? theme.fg("dim", hint) : "";
		const rule = fill >= 2 ? ` ${theme.fg("border", "─".repeat(fill - visibleWidth(suffix) - 1))}${suffix}` : "";
		const lines = [
			truncateToWidth(`${theme.fg("border", "── ")}${theme.fg("accent", theme.bold(shown))}${rule}`, width, "…"),
		];
		const treeTheme = getTreeTheme(theme);
		for (const [index, tool] of tools.entries()) {
			const prefix = treePrefix(treeTheme, index === tools.length - 1);
			const indent = width > prefix.width ? prefix.width : 0;
			const childLines = tool.render(width - indent);
			this.childBounds.push({ height: childLines.length, indent: pad + indent });
			for (const [i, line] of childLines.entries()) {
				lines.push(indent ? (i === 0 ? prefix.first : prefix.continuation) + line : line);
			}
		}
		if (pad === 0) return lines;
		const margin = " ".repeat(pad);
		return lines.map((line) => margin + line);
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		let row = 1;
		const tools = this.children as ToolExecutionComponent[];
		for (let index = 0; index < tools.length; index++) {
			const bounds = this.childBounds[index];
			if (!bounds) break;
			const { height, indent } = bounds;
			if (event.y >= row && event.y < row + height) {
				if (event.x < indent) return undefined;
				return tools[index]?.handleMouse({
					...event,
					x: event.x - indent,
					y: event.y - row,
					width: Math.max(1, event.width - indent - this.renderedPad),
					height,
				});
			}
			row += height;
		}
		return undefined;
	}
}
