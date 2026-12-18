import { Container, type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatToolDuration } from "../../../core/tools/render-utils.ts";
import { theme } from "../theme/theme.ts";
import type { ToolExecutionComponent } from "./tool-execution.ts";

export type ToolGroupKind = "read" | "search";

const LABELS: Record<ToolGroupKind, string> = {
	read: "Leitura",
	search: "Busca",
};

/** Consecutive read/list and search calls share one compact heading. */
export function toolGroupKind(toolName: string): ToolGroupKind | undefined {
	if (toolName === "read" || toolName === "ls") return "read";
	if (toolName === "grep" || toolName === "find") return "search";
	return undefined;
}

export class ToolGroupComponent extends Container {
	readonly kind: ToolGroupKind;
	private childHeights: number[] = [];

	constructor(kind: ToolGroupKind) {
		super();
		this.kind = kind;
	}

	addTool(tool: ToolExecutionComponent): void {
		this.addChild(tool);
	}

	removeTool(tool: ToolExecutionComponent): void {
		this.removeChild(tool);
	}

	setExpanded(expanded: boolean): void {
		for (const tool of this.children as ToolExecutionComponent[]) {
			tool.setExpanded(expanded);
		}
	}

	override render(width: number): string[] {
		const tools = this.children as ToolExecutionComponent[];
		if (tools.length === 0) return [];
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
		const rule = fill >= 2 ? ` ${theme.fg("border", "─".repeat(fill - 1))}` : "";
		const lines = [`${theme.fg("border", "── ")}${theme.fg("accent", theme.bold(shown))}${rule}`];
		const childWidth = Math.max(1, width - 2);
		this.childHeights = [];
		for (const tool of tools) {
			const childLines = tool.render(childWidth);
			this.childHeights.push(childLines.length);
			// Box-backed rows pad to childWidth; the two-cell indent keeps the group scannable.
			for (const line of childLines) lines.push(`  ${line}`);
		}
		return lines;
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
		let row = 1;
		const tools = this.children as ToolExecutionComponent[];
		for (let index = 0; index < tools.length; index++) {
			const height = this.childHeights[index] ?? 0;
			if (event.y >= row && event.y < row + height) {
				return tools[index]?.handleMouse({
					...event,
					x: Math.max(0, event.x - 2),
					y: event.y - row,
					width: Math.max(1, event.width - 2),
					height,
				});
			}
			row += height;
		}
		return undefined;
	}
}
