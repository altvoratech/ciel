import { Editor, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { keyText } from "../../modes/interactive/components/keybinding-hints.ts";
import { getEditorTheme } from "../../modes/interactive/theme/theme.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { singleLine } from "./conversation.ts";
import { questionRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const parameters = Type.Object(
	{
		i: toolIntent,
		question: Type.String({ minLength: 1, maxLength: 600 }),
		options: Type.Array(
			Type.Object(
				{
					label: Type.String({ minLength: 1, maxLength: 120 }),
					description: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
				},
				{ additionalProperties: false },
			),
			{ minItems: 1, maxItems: 8 },
		),
	},
	{ additionalProperties: false },
);

const other = "Escrever outra resposta";
type Choice = { answer: string; wasCustom: boolean; index?: number };

// Native variant of the catalog's question dialog. RPC clients use their own selector and input.
export const questionTool = {
	name: "question",
	label: "Pergunta com opções",
	exposure: "model-only",
	defaultActive: false,
	executionMode: "sequential",
	description:
		"Ask one question with labeled choices and optional descriptions. Never request secrets or treat an answer as approval.",
	promptSnippet: "Clarify a decision with described options and a free-text alternative",
	promptGuidelines: [
		"Use question when a decision requires explaining the alternatives. If skipped, leave it open and do not ask again.",
	],
	parameters,
	...questionRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		const question = singleLine(args.question);
		const title = `Pergunta do modelo · ${question}`;
		const options = args.options.map((o) => singleLine(o.label));
		if (new Set([...options, other]).size !== options.length + 1) throw new Error("Provide distinct choices.");
		const descriptions = args.options.map((o) =>
			o.description === undefined ? undefined : singleLine(o.description),
		);
		const labels = [...options, other];
		const select = (index: number): Choice => ({ answer: options[index], index: index + 1, wasCustom: false });
		let choice: Choice | undefined;
		if (ctx.mode === "tui") {
			choice = await ctx.ui.custom<Choice | undefined>(
				(tui, theme, keys, done) => {
					let cursor = 0;
					let editing = false;
					const editor = new Editor(tui, getEditorTheme());
					const cancel = () => done(undefined);
					signal?.addEventListener("abort", cancel, { once: true });
					function back() {
						editing = false;
						editor.setText("");
					}
					editor.onSubmit = (value) => {
						const answer = value.trim();
						if (answer) done({ answer, wasCustom: true });
						else back();
					};
					return {
						dispose: () => signal?.removeEventListener("abort", cancel),
						invalidate: () => editor.invalidate(),
						handleInput(data) {
							if (keys.matches(data, "tui.select.cancel")) {
								if (editing) back();
								else cancel();
							} else if (editing) editor.handleInput(data);
							else if (keys.matches(data, "tui.select.up")) cursor = Math.max(0, cursor - 1);
							else if (keys.matches(data, "tui.select.down")) cursor = Math.min(options.length, cursor + 1);
							else if (keys.matches(data, "tui.select.confirm")) {
								if (cursor === options.length) editing = true;
								else done(select(cursor));
							}
							tui.requestRender();
						},
						render(width) {
							const wrap = (text: string) => wrapTextWithAnsi(text, Math.max(1, width));
							const lines = wrap(theme.fg("accent", title));
							for (const [index, label] of labels.entries()) {
								const selected = cursor === index;
								lines.push(
									...wrap(
										theme.fg(selected ? "accent" : "text", `${selected ? ">" : " "} ${index + 1}. ${label}`),
									),
								);
								if (descriptions[index]) lines.push(...wrap(theme.fg("muted", `     ${descriptions[index]}`)));
							}
							if (editing) lines.push(...editor.render(width));
							const hint = editing
								? `${keyText("tui.input.submit")} enviar · ${keyText("tui.select.cancel")} voltar`
								: `${keyText("tui.select.up")}/${keyText("tui.select.down")} navegar · ${keyText("tui.select.confirm")} escolher · ${keyText("tui.select.cancel")} pular`;
							lines.push(...wrap(theme.fg("dim", hint)));
							return lines;
						},
					};
				},
				{ blocked: { kind: "question", message: title } },
			);
		} else {
			const dialog = { signal, dialog: { kind: "question" as const } };
			const rows = labels.map(
				(label, index) => `${index + 1}. ${label}${descriptions[index] ? ` — ${descriptions[index]}` : ""}`,
			);
			const selected = await ctx.ui.select(title, rows, dialog);
			signal?.throwIfAborted();
			if (selected !== undefined) {
				const index = rows.indexOf(selected);
				if (index === options.length) {
					const answer = (await ctx.ui.input(title, "Sua resposta", dialog))?.trim();
					if (answer) choice = { answer, wasCustom: true };
				} else if (index >= 0) choice = select(index);
			}
		}
		signal?.throwIfAborted();
		const result = choice ? { answered: true, ...choice } : { answered: false };
		return { content: [{ type: "text", text: JSON.stringify(result) }], details: { question, options, ...result } };
	},
} satisfies ToolDefinition<typeof parameters>;
