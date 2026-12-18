import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "../utils.ts";

export type TreeStatus = "pending" | "running" | "success" | "warning" | "error" | "cancelled";

export interface TreeRow {
	text: string;
	status?: TreeStatus;
}

export interface TreeSymbols {
	branch: string;
	last: string;
	vertical: string;
	ellipsis: string;
	status: Record<TreeStatus, string>;
}

export const unicodeTreeSymbols: TreeSymbols = {
	branch: "├─",
	last: "└─",
	vertical: "│",
	ellipsis: "…",
	status: { pending: "○", running: "◉", success: "✓", warning: "!", error: "×", cancelled: "–" },
};

export const asciiTreeSymbols: TreeSymbols = {
	branch: "|-",
	last: "`-",
	vertical: "|",
	ellipsis: "...",
	status: { pending: "o", running: ">", success: "+", warning: "!", error: "x", cancelled: "-" },
};

export interface TreeTheme {
	symbols?: TreeSymbols;
	connector?: (text: string) => string;
	marker?: (status: TreeStatus, text: string) => string;
}

/** Shared gutter for text rows and components that handle their own wrapping and mouse events. */
export function treePrefix(theme: TreeTheme, last: boolean, status?: TreeStatus) {
	const symbols = theme.symbols ?? unicodeTreeSymbols;
	const branch = last ? symbols.last : symbols.branch;
	const marker = status ? symbols.status[status] : "";
	const icon = status ? `${theme.marker?.(status, marker) ?? marker} ` : "";
	const first = `${theme.connector?.(branch) ?? branch} ${icon}`;
	const width = visibleWidth(first);
	const bar = last ? "" : symbols.vertical;
	const continuation = (theme.connector?.(bar) ?? bar) + " ".repeat(Math.max(0, width - visibleWidth(bar)));
	return { first, continuation, width };
}

/** One level of siblings. A compact tree reserves one visual line per row. */
export class Tree implements Component {
	private readonly rows: readonly TreeRow[];
	private readonly theme: TreeTheme;
	private readonly compact: boolean;

	constructor(rows: readonly TreeRow[], theme: TreeTheme = {}, compact = false) {
		this.rows = rows;
		this.theme = theme;
		this.compact = compact;
	}

	invalidate(): void {}

	render(width: number): string[] {
		if (width < 1) return [];
		const symbols = this.theme.symbols ?? unicodeTreeSymbols;
		const lines: string[] = [];
		for (const [index, row] of this.rows.entries()) {
			const prefix = treePrefix(this.theme, index === this.rows.length - 1, row.status);
			const text = row.text.replace(/\t/g, "   ");
			if (this.compact || width <= prefix.width + 1) {
				lines.push(truncateToWidth(prefix.first + text.replace(/\r?\n/g, " "), width, symbols.ellipsis));
				continue;
			}
			for (const [i, part] of wrapTextWithAnsi(text, width - prefix.width).entries()) {
				lines.push((i === 0 ? prefix.first : prefix.continuation) + part);
			}
		}
		return lines;
	}
}
