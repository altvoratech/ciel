import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

/**
 * Text component that truncates to fit viewport width
 */
export class TruncatedText implements Component {
	private text: string;
	private paddingX: number;
	private paddingY: number;
	private readonly suffix: string;

	/** Optional right-aligned metadata is kept whole when at least one label cell fits. */
	constructor(text: string, paddingX: number = 0, paddingY: number = 0, suffix = "") {
		this.text = text;
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.suffix = suffix;
	}

	invalidate(): void {
		// No cached state to invalidate currently
	}

	render(width: number): string[] {
		const result: string[] = [];

		// Empty line padded to width
		const emptyLine = " ".repeat(width);

		// Add vertical padding above
		for (let i = 0; i < this.paddingY; i++) {
			result.push(emptyLine);
		}

		// Calculate available width after horizontal padding
		const padding = Math.min(this.paddingX, Math.max(0, Math.floor((width - 1) / 2)));
		const availableWidth = Math.max(0, width - padding * 2);

		// Take only the first line (stop at newline)
		let singleLineText = this.text;
		const newlineIndex = this.text.indexOf("\n");
		if (newlineIndex !== -1) {
			singleLineText = this.text.substring(0, newlineIndex);
		}

		// Truncate text if needed (accounting for ANSI codes)
		const suffixWidth = visibleWidth(this.suffix);
		const suffix = suffixWidth && availableWidth >= suffixWidth + 3 ? this.suffix : "";
		const displayText = truncateToWidth(
			singleLineText,
			suffix ? availableWidth - suffixWidth - 2 : availableWidth,
			this.suffix ? "…" : "...",
		);

		// Add horizontal padding
		const leftPadding = " ".repeat(padding);
		const rightPadding = " ".repeat(padding);
		const lineWithPadding = leftPadding + displayText + rightPadding;

		// Pad line to exactly width characters
		const lineVisibleWidth = visibleWidth(lineWithPadding);
		const paddingNeeded = Math.max(0, width - lineVisibleWidth - (suffix ? suffixWidth : 0));
		const finalLine = leftPadding + displayText + " ".repeat(paddingNeeded) + suffix + rightPadding;

		result.push(finalLine);

		// Add vertical padding below
		for (let i = 0; i < this.paddingY; i++) {
			result.push(emptyLine);
		}

		return result;
	}
}
