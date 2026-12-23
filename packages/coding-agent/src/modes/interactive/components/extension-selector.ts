/**
 * Generic selector component for extensions.
 * Displays a list of string options with keyboard navigation.
 */

import {
	Container,
	getKeybindings,
	getSelectPageIndex,
	Spacer,
	Text,
	type TUI,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";

export interface ExtensionSelectorOptions {
	kind?: "approval" | "project_trust" | "question";
	labels?: string[];
	tui?: TUI;
	timeout?: number;
	onToggleToolsExpanded?: () => void;
	description?: string;
}

class ApprovalDetails extends Text {
	private readonly tui?: TUI;
	private offset = 0;
	private pageSize = 1;
	private maxOffset = 0;

	constructor(details: string[], tui?: TUI) {
		const lines = details.map((line) => {
			const end = line.indexOf(":") + 1;
			const color = line.startsWith("Risco:") ? "warning" : "muted";
			return theme.fg(color, theme.bold(line.slice(0, end))) + line.slice(end);
		});
		super(lines.join("\n"), 1, 0);
		this.tui = tui;
	}

	page(data: string): boolean {
		const next = getSelectPageIndex(getKeybindings(), data, this.offset, this.maxOffset + 1, this.pageSize);
		if (next === undefined) return false;
		this.offset = next;
		return true;
	}

	override render(width: number): readonly string[] {
		const lines = super.render(width);
		// Reserve space for borders, heading, choices, hints and the editor status.
		this.pageSize = Math.max(1, (this.tui?.terminal.rows ?? 24) - 12);
		this.maxOffset = Math.max(0, lines.length - this.pageSize);
		this.offset = Math.min(this.offset, this.maxOffset);
		if (!this.maxOffset) return lines;
		const end = this.offset + this.pageSize;
		const hint = ` ${this.offset + 1}–${end}/${lines.length} · ${keyText("tui.select.pageUp")}/${keyText("tui.select.pageDown")} detalhes`;
		return [...lines.slice(this.offset, end), truncateToWidth(theme.fg("muted", hint), width)];
	}
}

export class ExtensionSelectorComponent extends Container {
	private options: string[];
	private labels: string[];
	private selectedIndex = 0;
	private approvalDetails?: ApprovalDetails;
	private listContainer: Container;
	private onSelectCallback: (option: string) => void;
	private onCancelCallback: () => void;
	private titleText: Text;
	private baseTitle: string;
	private countdown: CountdownTimer | undefined;
	private onToggleToolsExpanded: (() => void) | undefined;

	constructor(
		title: string,
		options: string[],
		onSelect: (option: string) => void,
		onCancel: () => void,
		opts?: ExtensionSelectorOptions,
	) {
		super();

		this.options = options;
		this.labels =
			opts?.kind === "approval"
				? options.map((value) =>
						value === "approve"
							? "Permitir uma vez"
							: value === "grant"
								? "Permitir diretório neste ramo"
								: "Negar",
					)
				: (opts?.labels ?? options);
		this.onSelectCallback = onSelect;
		this.onCancelCallback = onCancel;
		this.onToggleToolsExpanded = opts?.onToggleToolsExpanded;
		const approval = opts?.kind === "approval";
		const [heading, ...details] = approval ? title.split("\n") : [title];
		this.baseTitle = heading;

		this.addChild(new DynamicBorder());
		if (!approval) this.addChild(new Spacer(1));

		this.titleText = new Text(theme.fg("accent", theme.bold(heading)), 1, 0);
		this.addChild(this.titleText);
		if (details.length) {
			this.approvalDetails = new ApprovalDetails(details, opts?.tui);
			this.addChild(this.approvalDetails);
		}
		if (opts?.description) {
			this.addChild(new Spacer(1));
			this.addChild(new Text(theme.fg("text", opts.description), 1, 0));
		}
		this.addChild(new Spacer(1));

		if (opts?.timeout && opts.timeout > 0 && opts.tui) {
			this.countdown = new CountdownTimer(
				opts.timeout,
				opts.tui,
				(s) => this.titleText.setText(theme.fg("accent", theme.bold(`${this.baseTitle} (${s}s)`))),
				approval ? undefined : () => this.onCancelCallback(),
			);
		}

		this.listContainer = new Container();
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));
		this.addChild(
			new Text(
				rawKeyHint(approval ? `${keyText("tui.select.up")}/${keyText("tui.select.down")}` : "↑↓", "Navegar") +
					"  " +
					keyHint("tui.select.confirm", "Confirmar") +
					"  " +
					keyHint("tui.select.cancel", opts?.kind === "question" ? "Pular" : "Cancelar"),
				1,
				0,
			),
		);
		if (!approval) this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());

		this.updateList();
	}

	private updateList(): void {
		this.listContainer.clear();

		const maxVisible = 10;
		// Center the window on the selection, then clamp it to the list boundaries.
		const startIndex = Math.max(
			0,
			Math.min(this.selectedIndex - Math.floor(maxVisible / 2), this.options.length - maxVisible),
		);
		const endIndex = Math.min(startIndex + maxVisible, this.options.length);

		for (let i = startIndex; i < endIndex; i++) {
			const isSelected = i === this.selectedIndex;
			const text = isSelected
				? theme.fg("accent", "→ ") + theme.fg("accent", this.labels[i])
				: `  ${theme.fg("text", this.labels[i])}`;
			this.listContainer.addChild(new Text(text, 1, 0));
		}

		if (startIndex > 0 || endIndex < this.options.length) {
			const scrollInfo = theme.fg("muted", `  (${this.selectedIndex + 1}/${this.options.length})`);
			this.listContainer.addChild(new Text(scrollInfo, 0, 0));
		}
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "app.tools.expand")) {
			this.onToggleToolsExpanded?.();
		} else if (this.approvalDetails?.page(keyData)) {
			return;
		} else if (kb.matches(keyData, "tui.select.up") || keyData === "k") {
			this.selectedIndex = Math.max(0, this.selectedIndex - 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.down") || keyData === "j") {
			this.selectedIndex = Math.min(this.options.length - 1, this.selectedIndex + 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
			const selected = this.options[this.selectedIndex];
			if (selected) this.onSelectCallback(selected);
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			this.onCancelCallback();
		}
	}

	dispose(): void {
		this.countdown?.dispose();
	}
}
