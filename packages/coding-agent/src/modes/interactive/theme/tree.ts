import type { TreeTheme } from "@earendil-works/pi-tui";
import type { Theme } from "./theme.ts";

const colors = {
	pending: "muted",
	running: "accent",
	success: "success",
	warning: "warning",
	error: "error",
	cancelled: "dim",
} as const;

export function getTreeTheme(theme: Theme): TreeTheme {
	return {
		connector: (text) => theme.fg("dim", text),
		marker: (status, text) => theme.fg(colors[status], text),
	};
}
