// Both live updates and JSONL replay use the same per-task counters.
import {
	Container,
	Markdown,
	Spacer,
	Text,
	Tree,
	type TreeRow,
	type TreeStatus,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { getMarkdownTheme, type Theme } from "../../../modes/interactive/theme/theme.ts";
import { getTreeTheme } from "../../../modes/interactive/theme/tree.ts";
import type { ToolCallSummary } from "../../delegation/ciel-delegate.ts";
import { createUsageTotals, type UsageTotals } from "../../diagnostics/usage-totals.ts";
import type { ToolRenderers } from "../../extensions/types.ts";
import {
	formatTokens,
	formatToolCallWithArgs,
	formatToolDuration,
	getTextOutput,
	toolActivity,
} from "../render-utils.ts";

const states = new Map<string, [string, TreeStatus]>([
	["queued", ["queued", "pending"]],
	["running", ["running", "running"]],
	["ok", ["done", "success"]],
	["error", ["error", "error"]],
	["timeout", ["timed out", "error"]],
	["cancelled", ["cancelled", "cancelled"]],
	["budget", ["limit reached", "warning"]],
]);

function progress(details: unknown): TreeRow[] {
	if (!details || typeof details !== "object" || !("tasks" in details) || !Array.isArray(details.tasks)) return [];
	const tasks = details.tasks;
	return tasks.flatMap((task, index) => {
		if (
			!task ||
			typeof task.status !== "string" ||
			typeof task.calls !== "number" ||
			typeof task.tokens !== "number" ||
			typeof task.durationMs !== "number"
		)
			return [];
		const duration = task.durationMs ? ` · ${formatToolDuration(task.durationMs)}` : "";
		const calls = task.calls === 1 ? "1 call" : `${task.calls} calls`;
		const [label, status] = states.get(task.status) ?? ["?", "warning"];
		return [{ status, text: `${index + 1}. ${label} · ${calls} · ${task.tokens} tokens${duration}` }];
	});
}

function answers(output: string): string {
	// The stored result can be an error or an older tool with a different format.
	try {
		const rows: unknown = JSON.parse(output);
		if (Array.isArray(rows) && rows.every((row) => typeof row?.answer === "string")) {
			return rows
				.map(
					(row, index) =>
						`${index + 1}. ${row.answer.replace(/[\p{Cc}\p{Cf}]/gu, (c: string) => (c === "\n" ? "\n   " : " "))}`,
				)
				.join("\n");
		}
	} catch {
		return output;
	}
	return output;
}

const labels = new Map<string, string>([
	["queued", "na fila"],
	["running", "executando"],
	["ok", "concluído"],
	["error", "erro"],
	["timeout", "tempo esgotado"],
	["cancelled", "cancelado"],
	["budget", "limite atingido"],
]);
const previewLines = 5;
const previewWidth = 60;

interface Child {
	agent: string;
	status: string;
	calls: number;
	tokens: number;
	durationMs: number;
	toolCalls: ToolCallSummary[];
	usage: UsageTotals | undefined;
	error: string;
}

// Stored details and streamed arguments cross a trust boundary: nothing here assumes their shape.
function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function count(value: unknown): number {
	return typeof value === "number" ? value : 0;
}

function oneLine(value: unknown): string {
	return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim() : "";
}

function children(details: unknown): Child[] {
	const tasks = record(details)?.tasks;
	if (!Array.isArray(tasks)) return [];
	return tasks.flatMap((value: unknown) => {
		const task = record(value);
		if (!task || typeof task.status !== "string") return [];
		const usage = record(task.usage);
		const toolCalls = Array.isArray(task.toolCalls)
			? task.toolCalls.flatMap((entry: unknown) => {
					const call = record(entry);
					return call && typeof call.name === "string"
						? [{ name: oneLine(call.name), summary: oneLine(call.summary) }]
						: [];
				})
			: [];
		return [
			{
				agent: oneLine(task.agent),
				status: task.status,
				calls: count(task.calls),
				tokens: count(task.tokens),
				durationMs: count(task.durationMs),
				toolCalls,
				usage: usage && {
					input: count(usage.input),
					output: count(usage.output),
					cacheRead: count(usage.cacheRead),
					cacheWrite: count(usage.cacheWrite),
					cost: count(usage.cost),
				},
				error: oneLine(task.error),
			},
		];
	});
}

function usageText(usage: UsageTotals): string {
	const { input, output, cacheRead, cacheWrite, cost } = usage;
	return `↑${formatTokens(input)} ↓${formatTokens(output)} R${formatTokens(cacheRead)} W${formatTokens(cacheWrite)} $${cost.toFixed(4)}`;
}

function callText(call: ToolCallSummary): string {
	return call.summary ? `${call.name} ${call.summary}` : call.name;
}

function row(child: Child, index: number): TreeRow {
	const [, status] = states.get(child.status) ?? ["?", "warning"];
	const parts = [
		`${index + 1}. ${child.agent ? `${child.agent} · ` : ""}${labels.get(child.status) ?? "?"}`,
		plural(child.calls, "chamada", "chamadas"),
		`${formatTokens(child.tokens)} tokens`,
		...(child.usage ? [`$${child.usage.cost.toFixed(4)}`] : []),
		...(child.durationMs ? [formatToolDuration(child.durationMs)] : []),
		...(child.toolCalls.length ? [callText(child.toolCalls[child.toolCalls.length - 1])] : []),
	];
	return { status, text: parts.join(" · ") };
}

/** The answer of each child, in order, from the text result the model also reads. */
function childAnswers(output: string): string[] | undefined {
	try {
		const rows: unknown = JSON.parse(output);
		if (!Array.isArray(rows)) return undefined;
		return rows.map((entry: unknown) => {
			const answer = record(entry)?.answer;
			return typeof answer === "string"
				? answer.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : " "))
				: "";
		});
	} catch {
		return undefined;
	}
}

function plural(total: number, one: string, many: string): string {
	return `${total} ${total === 1 ? one : many}`;
}

function jobs(value: unknown): Array<{ agent: string; task: string }> {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry: unknown) => {
		const job = record(entry);
		return job && typeof job.agent === "string" && typeof job.task === "string"
			? [{ agent: oneLine(job.agent), task: oneLine(job.task.replaceAll("{previous}", "")) }]
			: [];
	});
}

/** The plan of the call: the mode, and one line per step or task as `agent · task…`. */
function preview(args: unknown, theme: Theme): string {
	const input = record(args);
	const chain = jobs(input?.chain);
	const parallel = jobs(input?.tasks);
	let mode: string | undefined;
	let list = jobs([input]);
	if (chain.length) {
		mode = `cadeia (${plural(chain.length, "passo", "passos")})`;
		list = chain;
	} else if (parallel.length) {
		mode = `paralelo (${plural(parallel.length, "tarefa", "tarefas")})`;
		list = parallel;
	}
	const lines = list.slice(0, previewLines).map(({ agent, task }, index) => {
		const number = mode ? theme.fg("muted", `${index + 1}. `) : "";
		return `  ${number}${theme.fg("accent", agent)}${theme.fg("dim", ` · ${truncateToWidth(task, previewWidth, "…")}`)}`;
	});
	if (list.length > previewLines) lines.push(`  ${theme.fg("muted", `… +${list.length - previewLines} mais`)}`);
	return [...(mode ? [` ${theme.fg("accent", mode)}`] : []), ...lines.map((line) => `\n${line}`)].join("");
}

export const subagentRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		const title = toolActivity(context, theme);
		if (context.expanded) return new Text(title + formatToolCallWithArgs("Subagentes", args, theme, true), 0, 0);
		return new Text(title + theme.fg("toolTitle", theme.bold("Subagentes")) + preview(args, theme), 0, 0);
	},
	renderResult(result, options, theme, context) {
		const panel = new Container();
		const output = getTextOutput(result, false);
		const markdown = getMarkdownTheme();
		const kids = children(result.details);
		if (!kids.length) {
			panel.addChild(new Markdown(answers(output), 0, 0, markdown));
			return panel;
		}
		if (!options.expanded) {
			panel.addChild(new Tree(kids.map(row), getTreeTheme(theme)));
			kids.forEach((child, index) => {
				if (child.error) panel.addChild(new Text(theme.fg("error", `${index + 1}. ${child.error}`), 0, 0));
			});
			if (!options.isPartial)
				panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} para expandir`), 0, 0));
			return panel;
		}
		const replies = childAnswers(output) ?? [];
		const total = createUsageTotals();
		kids.forEach((child, index) => {
			const [label, status] = states.get(child.status) ?? ["?", "warning"];
			const color = status === "success" ? "success" : status === "error" ? "error" : "warning";
			const agent = child.agent ? `${child.agent} · ` : "";
			const duration = child.durationMs ? ` · ${formatToolDuration(child.durationMs)}` : "";
			if (index) panel.addChild(new Spacer(1));
			panel.addChild(
				new Text(
					theme.fg("muted", "─── ") +
						theme.fg(color, `${index + 1}. ${agent}${labels.get(child.status) ?? label}${duration}`),
					0,
					0,
				),
			);
			if (child.error) panel.addChild(new Text(theme.fg("error", `Erro: ${child.error}`), 0, 0));
			if (child.calls > child.toolCalls.length)
				panel.addChild(
					new Text(theme.fg("muted", `… ${child.calls - child.toolCalls.length} chamadas anteriores`), 0, 0),
				);
			for (const call of child.toolCalls)
				panel.addChild(new Text(`${theme.fg("muted", "→ ")}${theme.fg("toolOutput", callText(call))}`, 0, 0));
			const reply = replies[index];
			// A failed child's answer is its error message, already shown above. Both sides are compared on one line.
			if (reply && oneLine(reply) !== child.error) {
				panel.addChild(new Spacer(1));
				panel.addChild(new Markdown(reply, 0, 0, markdown));
			}
			if (child.usage) {
				for (const key of ["input", "output", "cacheRead", "cacheWrite", "cost"] as const)
					total[key] += child.usage[key];
				if (kids.length > 1) panel.addChild(new Text(theme.fg("dim", usageText(child.usage)), 0, 0));
			}
		});
		panel.addChild(new Spacer(1));
		panel.addChild(new Text(theme.fg("dim", `Total: ${usageText(total)}`), 0, 0));
		return panel;
	},
};

export const delegateRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		return new Text(
			toolActivity(context, theme) +
				formatToolCallWithArgs("Investigations", context.expanded ? args : {}, theme, context.expanded),
			0,
			0,
		);
	},
	renderResult(result, options, theme, context) {
		const rows = progress(result.details);
		const panel = new Container();
		const color = context.isError ? "error" : "toolOutput";
		if (rows.length) {
			panel.addChild(new Text(theme.fg(color, `Investigations: ${rows.length} in parallel`), 0, 0));
			panel.addChild(new Tree(rows, getTreeTheme(theme)));
		}
		if (!rows.length || options.expanded)
			panel.addChild(new Text(theme.fg(color, answers(getTextOutput(result, false))), 0, 0));
		else if (!options.isPartial)
			panel.addChild(new Text(theme.fg("dim", `${context.keyText("app.tools.expand")} to expand`), 0, 0));
		return panel;
	},
};
