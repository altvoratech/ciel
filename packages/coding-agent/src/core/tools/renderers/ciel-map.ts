// Render the same map response in a live terminal and in a resumed session.
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import type { ToolRenderers } from "../../extensions/types.ts";
import { formatToolCallWithArgs, getTextOutput, toolActivity } from "../render-utils.ts";

const numbers = new Intl.NumberFormat("pt-BR");

function previewItem(item: unknown): string {
	if (typeof item === "string") return item;
	if (!item || typeof item !== "object") return String(item);
	if ("path" in item && typeof item.path === "string") {
		if ("symbol" in item && typeof item.symbol === "string") return `${item.symbol} · ${item.path}`;
		if ("kind" in item && typeof item.kind === "string") return `${item.kind} · ${item.path}`;
		if ("lines" in item && typeof item.lines === "number")
			return `${item.path} · ${numbers.format(item.lines)} linhas`;
		if ("files" in item && typeof item.files === "number")
			return `${item.path} · ${numbers.format(item.files)} arquivos`;
	}
	if ("utc" in item && typeof item.utc === "string" && "changes" in item && typeof item.changes === "number") {
		return `${item.utc} · ${numbers.format(item.changes)} alterações`;
	}
	return Object.entries(item)
		.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
		.join(" · ");
}

function formatMapResult(action: unknown, offset: number, output: string, expanded: boolean): string {
	// The JSONL can contain old results, errors or another tool with the same name.
	let data: unknown;
	try {
		data = JSON.parse(output);
	} catch {
		return output;
	}
	if (
		!data ||
		typeof data !== "object" ||
		!("items" in data) ||
		!Array.isArray(data.items) ||
		!("count" in data) ||
		typeof data.count !== "number"
	)
		return output;
	if (expanded) return JSON.stringify(data, null, 2);
	const page = data.items.length < data.count ? ` · ${data.items.length} nesta página` : "";
	const next =
		"nextOffset" in data && typeof data.nextOffset === "number" ? ` · próximo offset=${data.nextOffset}` : "";
	if (action === "overview" && "totals" in data) {
		const t = data.totals;
		if (
			t &&
			typeof t === "object" &&
			"files" in t &&
			typeof t.files === "number" &&
			"importsResolved" in t &&
			typeof t.importsResolved === "number" &&
			"importsMissing" in t &&
			typeof t.importsMissing === "number"
		) {
			const lines = "lines" in t && typeof t.lines === "number" ? ` · ${numbers.format(t.lines)} linhas` : "";
			return `${numbers.format(t.files)} arquivos${lines}\nImports resolvidos: ${numbers.format(t.importsResolved)} · não resolvidos: ${numbers.format(t.importsMissing)}${next}`;
		}
	}
	const count = `${numbers.format(data.count)} ${data.count === 1 ? "resultado" : "resultados"}`;
	const preview = data.items.slice(0, 3).map((item: unknown, index: number) => {
		const prefix = action === "trace" ? `${offset + index + 1}. ` : "";
		return truncateToWidth(prefix + previewItem(item).replace(/[\p{Cc}\p{Cf}]/gu, " "), 90, "…");
	});
	if (data.items.length > preview.length) preview.push(`… mais ${data.items.length - preview.length} nesta página`);
	return [`${count}${page}${next}`, ...preview].join("\n");
}

export const mapRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		const { i: _intent, ...query } = (args ?? {}) as Record<string, unknown>;
		return new Text(
			toolActivity(context, theme) + formatToolCallWithArgs("ciel_map", query, theme, context.expanded),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const output = getTextOutput(result, context.showImages);
		if (context.isError || options.isPartial) {
			return new Text(theme.fg(context.isError ? "error" : "toolOutput", output), 0, 0);
		}
		const args = context.args as { action?: unknown; offset?: unknown } | undefined;
		const summary = formatMapResult(
			args?.action,
			typeof args?.offset === "number" ? args.offset : 0,
			output,
			options.expanded,
		);
		const hint =
			options.expanded || summary === output
				? ""
				: theme.fg("dim", ` (${context.keyText("app.tools.expand")} para expandir)`);
		return new Text(theme.fg("toolOutput", summary) + hint, 0, 0);
	},
};
