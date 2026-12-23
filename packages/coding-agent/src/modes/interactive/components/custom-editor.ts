import {
	type Component,
	Editor,
	type EditorOptions,
	type EditorTheme,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { AppKeybinding, KeybindingsManager } from "../../../core/terminal/keybindings.ts";
import type { StatusIndicator } from "./status-indicator.ts";

/** Columns taken by the box around the input: a rail and a space on each side. */
const BOX_CHROME = 4;
/** Narrower terminals keep the plain rules so the text still has room. */
const BOX_MIN_WIDTH = 20;
/** Border cells kept free for the working status and the scroll hint before a label is dropped. */
const BORDER_MIN_RULE = 6;

/** Labels for the box's top border. Each side lists styled variants from the fullest to the shortest. */
export interface BorderTitle {
	left: readonly string[];
	right: readonly string[];
}

export type CustomEditorOptions = EditorOptions & {
	/** Render working, compaction, summarization, and retry status in the editor's top border. */
	embedWorkingStatus?: boolean;
};

/**
 * Custom editor that handles app-level keybindings for coding-agent.
 */
export class CustomEditor extends Editor {
	private keybindings: KeybindingsManager;
	private workingStatusIndicator: StatusIndicator | undefined;
	private statusLine: Component | undefined;
	private borderTitle: (() => BorderTitle) | undefined;
	private renderedEditorHeight = 0;
	private renderedStatusHeight = 0;
	private boxed = false;
	public readonly embedWorkingStatus: boolean;
	public actionHandlers: Map<AppKeybinding, () => void> = new Map();

	// Special handlers that can be dynamically replaced
	public onEscape?: () => void;
	public onCtrlD?: () => void;
	public onPasteImage?: () => void;
	/** Handler for extension-registered shortcuts. Returns true if handled. */
	public onExtensionShortcut?: (data: string) => boolean;

	constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, options?: CustomEditorOptions) {
		super(tui, theme, options);
		this.keybindings = keybindings;
		this.embedWorkingStatus = options?.embedWorkingStatus ?? false;
	}

	setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void {
		this.workingStatusIndicator = indicator;
	}

	/** Attach the status bar as the editor's own chrome, below the box and its autocomplete list. */
	setStatusLine(component: Component | undefined): void {
		this.statusLine = component;
		this.invalidate();
	}

	/** Draw labels in the box's top border, around the working status and the scroll hint. */
	setBorderTitle(provider: (() => BorderTitle) | undefined): void {
		this.borderTitle = provider;
		this.invalidate();
	}

	override invalidate(): void {
		super.invalidate();
		this.statusLine?.invalidate?.();
	}

	override render(width: number): string[] {
		this.boxed = this.statusLine !== undefined && width >= BOX_MIN_WIDTH;
		const editorLines = this.boxed ? this.renderBox(width) : super.render(width);
		const statusLines = width > 0 ? (this.statusLine?.render(width) ?? []) : [];
		this.renderedEditorHeight = editorLines.length;
		this.renderedStatusHeight = statusLines.length;
		if (statusLines.length === 0) return editorLines;
		return [...editorLines, ...statusLines];
	}

	/**
	 * Draw the input inside rounded corners and side rails. The editor lays its text out in the four
	 * columns left over by the rails and their inner spaces, so the cursor never touches a border.
	 */
	private renderBox(width: number): string[] {
		const lines = super.render(width - BOX_CHROME);
		const bottom = this.renderedVisibleLineCount + 1;
		const edge = (text: string) => this.borderColor(text);
		return lines.map((line, index) => {
			if (index === 0) return `${edge("╭─")}${line}${edge("─╮")}`;
			if (index < bottom) return `${edge("│")} ${line} ${edge("│")}`;
			if (index === bottom) return `${edge("╰─")}${line}${edge("─╯")}`;
			// The autocomplete list sits below the box, aligned with its text.
			return `  ${line}  `;
		});
	}

	override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const inner = this.boxed ? { x: event.x - BOX_CHROME / 2, width: Math.max(1, event.width - BOX_CHROME) } : {};
		if (this.renderedStatusHeight > 0 && event.y >= this.renderedEditorHeight) return { handled: true, focus: true };
		return super.handleMouse({ ...event, ...inner });
	}

	/** The widest variant that fits `room` with a space on each side, or "" when none does. */
	private fitLabel(variants: readonly string[], room: number): string {
		return variants.find((variant) => variant && visibleWidth(variant) + 2 <= room) ?? "";
	}

	/**
	 * In the box, the left label comes first; the right label takes only what remains, and the working
	 * status and scroll hint keep at least {@link BORDER_MIN_RULE} cells between them.
	 */
	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		const title = this.boxed ? this.borderTitle?.() : undefined;
		if (!title) return this.renderStatusBorder(width, hiddenLineCount);
		const left = this.fitLabel(title.left, width - BORDER_MIN_RULE);
		const leftWidth = left ? visibleWidth(left) + 2 : 0;
		const right = this.fitLabel(title.right, width - leftWidth - BORDER_MIN_RULE);
		const rightWidth = right ? visibleWidth(right) + 2 : 0;
		return (
			(left ? ` ${left} ` : "") +
			this.renderStatusBorder(width - leftWidth - rightWidth, hiddenLineCount) +
			(right ? ` ${right} ` : "")
		);
	}

	private renderStatusBorder(width: number, hiddenLineCount: number): string {
		if (!this.embedWorkingStatus || !this.workingStatusIndicator || width <= 0) {
			return super.renderTopBorder(width, hiddenLineCount);
		}

		let status = this.workingStatusIndicator.renderInBorder(Math.max(1, width - 5));
		let statusWidth = visibleWidth(status);
		if (statusWidth === 0) return super.renderTopBorder(width, hiddenLineCount);

		const overflowLabel = hiddenLineCount > 0 ? ` ↑ ${hiddenLineCount} more ` : undefined;
		const overflowLabelWidth = overflowLabel ? visibleWidth(overflowLabel) : 0;
		const overflowStart = Math.floor((width - overflowLabelWidth) / 2);
		const canFitOverflow = () =>
			overflowLabel !== undefined && overflowLabelWidth + 2 <= width && overflowStart - (3 + statusWidth + 1) >= 1;

		if (overflowLabel && !canFitOverflow()) {
			status = this.workingStatusIndicator.renderSpinnerInBorder(width);
			statusWidth = visibleWidth(status);
		}

		if (canFitOverflow()) {
			const leftBlockWidth = 3 + statusWidth + 1;
			return (
				this.borderColor("── ") +
				status +
				this.borderColor(
					` ${"─".repeat(overflowStart - leftBlockWidth)}${overflowLabel}${"─".repeat(width - overflowStart - overflowLabelWidth)}`,
				)
			);
		}

		if (width >= statusWidth + 5) {
			return this.borderColor("── ") + status + this.borderColor(` ${"─".repeat(width - statusWidth - 4)}`);
		}

		status = this.workingStatusIndicator.renderSpinnerInBorder(width);
		statusWidth = visibleWidth(status);
		const prefixWidth = Math.min(3, Math.max(0, width - statusWidth));
		return (
			this.borderColor("─".repeat(prefixWidth)) +
			status +
			this.borderColor("─".repeat(Math.max(0, width - prefixWidth - statusWidth)))
		);
	}

	/**
	 * Register a handler for an app action.
	 */
	onAction(action: AppKeybinding, handler: () => void): void {
		this.actionHandlers.set(action, handler);
	}

	handleInput(data: string): void {
		// Check extension-registered shortcuts first
		if (this.onExtensionShortcut?.(data)) {
			return;
		}

		// Selection page keys move an open autocomplete menu before app actions run.
		// This lets users bind Ctrl+V even though it pastes images by default.
		if (
			this.isShowingAutocomplete() &&
			(this.keybindings.matches(data, "tui.select.pageUp") || this.keybindings.matches(data, "tui.select.pageDown"))
		) {
			super.handleInput(data);
			return;
		}

		// Check for clipboard paste keybinding
		if (this.keybindings.matches(data, "app.clipboard.pasteImage")) {
			this.onPasteImage?.();
			return;
		}

		// Check app keybindings first

		// Escape/interrupt - only if autocomplete is NOT active
		if (this.keybindings.matches(data, "app.interrupt")) {
			if (!this.isShowingAutocomplete()) {
				// Use dynamic onEscape if set, otherwise registered handler
				const handler = this.onEscape ?? this.actionHandlers.get("app.interrupt");
				if (handler) {
					handler();
					return;
				}
			}
			// Let parent handle escape for autocomplete cancellation
			super.handleInput(data);
			return;
		}

		// Exit (Ctrl+D) - only when editor is empty
		if (this.keybindings.matches(data, "app.exit")) {
			if (this.getText().length === 0) {
				const handler = this.onCtrlD ?? this.actionHandlers.get("app.exit");
				if (handler) handler();
				return;
			}
			// Fall through to editor handling for delete-char-forward when not empty
		}

		// Explicit history bindings take precedence over app actions while the editor is focused.
		// This lets users bind Ctrl+P even though it cycles models by default.
		if (
			this.keybindings.matches(data, "tui.editor.historyPrevious") ||
			this.keybindings.matches(data, "tui.editor.historyNext")
		) {
			super.handleInput(data);
			return;
		}

		// Follow-up submit (Alt+Enter) - apply the selected autocomplete suggestion just like Enter does
		const followUpHandler = this.actionHandlers.get("app.message.followUp");
		if (followUpHandler && this.keybindings.matches(data, "app.message.followUp")) {
			if (this.confirmAutocomplete() === "applied") {
				return;
			}
			followUpHandler();
			return;
		}

		// Check all other app actions
		for (const [action, handler] of this.actionHandlers) {
			if (
				action !== "app.interrupt" &&
				action !== "app.exit" &&
				action !== "app.message.followUp" &&
				this.keybindings.matches(data, action)
			) {
				handler();
				return;
			}
		}

		// Pass to parent for editor handling
		super.handleInput(data);
	}
}
