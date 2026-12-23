import { Container, SettingsList, Text } from "@earendil-works/pi-tui";
import { getSettingsListTheme } from "../../modes/interactive/theme/theme.ts";
import type { ExtensionUIContext } from "../extensions/types.ts";
import type { ReadonlySessionManager } from "../session/session-manager.ts";

export const toolSelectionEntry = "ciel-tools";

// Only record overrides. Tools registered later retain their normal defaults.
export function branchToolChoices(manager: ReadonlySessionManager): Map<string, boolean> {
	const choices = new Map<string, boolean>();
	for (const entry of manager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== toolSelectionEntry) continue;
		const data: unknown = entry.data;
		if (
			data &&
			typeof data === "object" &&
			"name" in data &&
			typeof data.name === "string" &&
			"enabled" in data &&
			typeof data.enabled === "boolean"
		) {
			choices.set(data.name, data.enabled);
		}
	}
	return choices;
}

export function selectTools(
	ui: ExtensionUIContext,
	names: string[],
	active: Set<string>,
	change: (name: string, enabled: boolean) => void,
): Promise<void> {
	return ui.custom<void>((tui, theme, _keys, done) => {
		const container = new Container();
		container.addChild(new Text(theme.fg("accent", theme.bold("Ferramentas do ramo")), 0, 0));
		const list = new SettingsList(
			names.map((name) => ({
				id: name,
				label: name,
				currentValue: active.has(name) ? "ativa" : "inativa",
				values: ["ativa", "inativa"],
			})),
			Math.max(1, Math.min(names.length, 15, tui.terminal.rows - 6)),
			getSettingsListTheme(),
			(name, value) => change(name, value === "ativa"),
			() => done(),
			{ enableSearch: true },
		);
		container.addChild(list);
		return {
			capturesViewportInput: list.capturesViewportInput,
			render: (width) => container.render(width),
			invalidate: () => container.invalidate(),
			handleInput(data) {
				list.handleInput(data);
				tui.requestRender();
			},
		};
	});
}
