import { getSelectPageIndex, Markdown, truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionUIContext } from "../../../core/extensions/types.ts";
import { getMarkdownTheme } from "../theme/theme.ts";
import { BorderedLoader } from "./bordered-loader.ts";
import { keyText } from "./keybinding-hints.ts";

export function loadSessionSummary<T>(ui: ExtensionUIContext, generate: (signal: AbortSignal) => Promise<T>) {
	return ui.custom<T | undefined>((tui, theme, _keys, done) => {
		const loader = new BorderedLoader(tui, theme, "Summarizing this branch...");
		loader.onAbort = () => done(undefined);
		generate(loader.signal).then(
			(result) => done(loader.signal.aborted ? undefined : result),
			(error) => {
				if (!loader.signal.aborted) ui.notify(error instanceof Error ? error.message : String(error), "error");
				done(undefined);
			},
		);
		return loader;
	});
}

export function showSessionSummary(ui: ExtensionUIContext, text: string, stale: boolean) {
	return ui.custom<void>((tui, theme, keys, done) => {
		const markdown = new Markdown(text, 0, 0, getMarkdownTheme());
		let offset = 0;
		let last = 0;
		const pageSize = () => Math.max(1, tui.terminal.rows - 6);
		return {
			capturesViewportInput: true,
			handleInput(data) {
				if (keys.matches(data, "tui.select.cancel") || keys.matches(data, "tui.select.confirm")) return done();
				if (keys.matches(data, "tui.select.up")) offset = Math.max(0, offset - 1);
				else if (keys.matches(data, "tui.select.down")) offset = Math.min(last, offset + 1);
				else offset = getSelectPageIndex(keys, data, offset, last + 1, pageSize()) ?? offset;
				tui.requestRender();
			},
			invalidate: () => markdown.invalidate(),
			render(width) {
				const lines = markdown.render(width);
				const size = pageSize();
				last = Math.max(0, lines.length - size);
				offset = Math.min(offset, last);
				const position = last ? ` · ${offset + 1}–${offset + size}/${lines.length}` : "";
				const scroll = last ? `${keyText("tui.select.up")}/${keyText("tui.select.down")} scroll · ` : "";
				const title = `Session summary${stale ? " · outdated" : ""}${position}`;
				return [
					theme.fg(stale ? "warning" : "accent", truncateToWidth(title, width)),
					"",
					...lines.slice(offset, offset + size),
					theme.fg("dim", truncateToWidth(`${scroll}${keyText("tui.select.cancel")} close`, width)),
				];
			},
		};
	});
}
