import { Editor, type TUI, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { keyText } from "../../modes/interactive/components/keybinding-hints.ts";
import { getEditorTheme, type Theme } from "../../modes/interactive/theme/theme.ts";
import type { ExtensionUIContext, ToolDefinition } from "../extensions/types.ts";
import type { KeybindingsManager } from "../terminal/keybindings.ts";
import { choiceLabel, orderedChoices, singleLine } from "./conversation.ts";
import { otherAnswer, questionRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const optionsSchema = Type.Array(
	Type.Object(
		{
			label: Type.String({ minLength: 1, maxLength: 120 }),
			recommended: Type.Optional(Type.Boolean()),
			description: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
		},
		{ additionalProperties: false },
	),
	{ minItems: 2, maxItems: 8 },
);

const questionText = Type.String({ minLength: 1, maxLength: 600 });

const questionSchema = Type.Object(
	{
		i: toolIntent,
		question: Type.Optional(questionText),
		options: Type.Optional(optionsSchema),
		questions: Type.Optional(
			Type.Array(
				Type.Object(
					{
						id: Type.String({ minLength: 1, maxLength: 40 }),
						question: questionText,
						options: Type.Optional(optionsSchema),
						allowOther: Type.Optional(Type.Boolean()),
					},
					{ additionalProperties: false },
				),
				{ minItems: 2, maxItems: 5 },
			),
		),
	},
	{ additionalProperties: false },
);

/** One question as the dialogs show it. Without options, the only row is the written answer. */
type Ask = {
	id: string;
	question: string;
	options: string[];
	recommended: boolean;
	descriptions: Array<string | undefined>;
	allowOther: boolean;
};
type Answer = { answer: string; wasCustom: boolean; index?: number };
type Answers = Map<string, Answer>;

function prepare(id: string, question: string, options: Static<typeof optionsSchema> = [], allowOther = true): Ask {
	const ordered = orderedChoices(options);
	if (ordered[1]?.recommended) throw new Error("Recommend at most one option per question.");
	const labels = ordered.map((option) => singleLine(option.label));
	const other = allowOther || !labels.length;
	if (new Set([...labels, ...(other ? [otherAnswer] : [])]).size !== labels.length + (other ? 1 : 0))
		throw new Error("Provide distinct choices.");
	return {
		id,
		question: singleLine(question),
		options: labels,
		recommended: ordered[0]?.recommended === true,
		descriptions: ordered.map((option) =>
			option.description === undefined ? undefined : singleLine(option.description),
		),
		allowOther: other,
	};
}

function rows(ask: Ask): string[] {
	const labels = ask.options.map((label, index) => choiceLabel(label, ask.recommended && index === 0));
	return ask.allowOther ? [...labels, otherAnswer] : labels;
}

function titleOf(asks: Ask[], ask: Ask): string {
	const position = asks.length > 1 ? ` (${asks.indexOf(ask) + 1}/${asks.length})` : "";
	return `Pergunta do modelo${position} · ${ask.question}`;
}

/**
 * The inline TUI dialog. One question closes on its answer; several show a tab per question and a
 * review tab that submits once every question has an answer. Undefined: skipped, cancelled or aborted.
 */
function inlineDialog(asks: Ask[], signal: AbortSignal | undefined) {
	return (tui: TUI, theme: Theme, keys: KeybindingsManager, done: (answers: Answers | undefined) => void) => {
		const multi = asks.length > 1;
		const answers: Answers = new Map();
		let tab = 0;
		let cursor = 0;
		let editing = false;
		const editor = new Editor(tui, getEditorTheme());
		const cancel = () => done(undefined);
		signal?.addEventListener("abort", cancel, { once: true });
		const complete = () => asks.every((ask) => answers.has(ask.id));
		function back() {
			editing = false;
			editor.setText("");
		}
		function save(answer: Answer) {
			answers.set(asks[tab].id, answer);
			if (!multi) return done(answers);
			tab++;
			cursor = 0;
		}
		function moveTab(step: number) {
			tab = (tab + step + asks.length + 1) % (asks.length + 1);
			cursor = 0;
		}
		editor.onSubmit = (value) => {
			const answer = value.trim();
			back();
			if (answer) save({ answer, wasCustom: true });
		};
		return {
			dispose: () => signal?.removeEventListener("abort", cancel),
			invalidate: () => editor.invalidate(),
			handleInput(data: string) {
				if (editing) {
					if (keys.matches(data, "tui.select.cancel")) back();
					else editor.handleInput(data);
				} else if (multi && (keys.matches(data, "tui.input.tab") || keys.matches(data, "tui.editor.cursorRight")))
					moveTab(1);
				else if (multi && keys.matches(data, "tui.editor.cursorLeft")) moveTab(-1);
				else if (keys.matches(data, "tui.select.cancel")) return cancel();
				else if (tab === asks.length) {
					if (keys.matches(data, "tui.select.confirm") && complete()) return done(answers);
				} else {
					const ask = asks[tab];
					if (keys.matches(data, "tui.select.up")) cursor = Math.max(0, cursor - 1);
					else if (keys.matches(data, "tui.select.down")) cursor = Math.min(rows(ask).length - 1, cursor + 1);
					else if (keys.matches(data, "tui.select.confirm")) {
						if (cursor === ask.options.length) editing = true;
						else save({ answer: ask.options[cursor], index: cursor + 1, wasCustom: false });
					}
				}
				tui.requestRender();
			},
			render(width: number) {
				const lines: string[] = [];
				const wrap = (text: string) => lines.push(...wrapTextWithAnsi(text, Math.max(1, width)));
				if (multi) {
					const tabs = asks.map((ask, index) => {
						const label = ` ${answers.has(ask.id) ? "■" : "□"} ${ask.id} `;
						if (index === tab) return theme.bg("selectedBg", theme.fg("text", label));
						return theme.fg(answers.has(ask.id) ? "success" : "muted", label);
					});
					const submit = " ✓ Enviar ";
					tabs.push(
						tab === asks.length
							? theme.bg("selectedBg", theme.fg("text", submit))
							: theme.fg(complete() ? "success" : "dim", submit),
					);
					wrap(tabs.join(" "));
				}
				if (tab === asks.length) {
					wrap(theme.fg("accent", theme.bold("Revisão")));
					for (const ask of asks) {
						const answer = answers.get(ask.id);
						wrap(
							theme.fg("muted", `${ask.id}: `) +
								(answer
									? theme.fg(
											"text",
											answer.wasCustom
												? `(escrita) ${answer.answer}`
												: `${answer.index}. ${choiceLabel(answer.answer, ask.recommended && answer.index === 1)}`,
										)
									: theme.fg("dim", "—")),
						);
					}
					const missing = asks.filter((ask) => !answers.has(ask.id)).map((ask) => ask.id);
					wrap(
						missing.length
							? theme.fg("warning", `Sem resposta: ${missing.join(", ")}`)
							: theme.fg("success", `${keyText("tui.select.confirm")} envia as respostas`),
					);
				} else {
					const ask = asks[tab];
					wrap(theme.fg("accent", titleOf(asks, ask)));
					for (const [index, label] of rows(ask).entries()) {
						const selected = cursor === index;
						wrap(theme.fg(selected ? "accent" : "text", `${selected ? ">" : " "} ${index + 1}. ${label}`));
						const description = ask.descriptions[index];
						if (description) wrap(theme.fg("muted", `     ${description}`));
					}
					if (editing) {
						wrap(theme.fg("muted", "Sua resposta"));
						lines.push(...editor.render(width));
					}
				}
				const tabs = multi
					? `${keyText("tui.editor.cursorLeft")}/${keyText("tui.editor.cursorRight")} abas · `
					: "";
				const hint = editing
					? `${keyText("tui.input.submit")} enviar · ${keyText("tui.select.cancel")} voltar`
					: `${tabs}${keyText("tui.select.up")}/${keyText("tui.select.down")} navegar · ${keyText("tui.select.confirm")} escolher · ${keyText("tui.select.cancel")} ${multi ? "cancelar" : "pular"}`;
				wrap(theme.fg("dim", hint));
				return lines;
			},
		};
	};
}

/** RPC clients and free-text questions: one selector and one input per question, in order. */
async function askInSequence(asks: Ask[], ui: ExtensionUIContext, signal: AbortSignal | undefined): Promise<Answers> {
	const answers: Answers = new Map();
	const dialog = { signal, dialog: { kind: "question" as const } };
	for (const ask of asks) {
		const title = titleOf(asks, ask);
		let index = ask.options.length;
		if (ask.options.length) {
			const list = rows(ask).map(
				(label, i) => `${i + 1}. ${label}${ask.descriptions[i] ? ` — ${ask.descriptions[i]}` : ""}`,
			);
			const selected = await ui.select(title, list, dialog);
			signal?.throwIfAborted();
			index = selected === undefined ? -1 : list.indexOf(selected);
		}
		if (index >= 0 && index < ask.options.length)
			answers.set(ask.id, { answer: ask.options[index], index: index + 1, wasCustom: false });
		else if (index === ask.options.length && ask.allowOther) {
			const answer = (await ui.input(title, "Sua resposta", dialog))?.trim();
			signal?.throwIfAborted();
			if (answer) answers.set(ask.id, { answer, wasCustom: true });
		}
	}
	return answers;
}

export const askQuestion = {
	name: "ask_question",
	label: "Pergunta",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Ask one question, or 2-5 related ones with `questions`. Options take a label and optional description. When one choice is preferable, set recommended: true on that option only; it appears first. Omit options for free text. Never request secrets or use an answer as tool approval.",
	promptSnippet:
		"Ask the user when the available context leaves multiple plausible interpretations that would change what you do",
	promptGuidelines: [
		"If a question is skipped, leave the choice open and continue independent work without repeating it.",
	],
	parameters: questionSchema,
	...questionRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		if ((args.question === undefined) === (args.questions === undefined) || (args.questions && args.options))
			throw new Error("Use question ou questions.");
		const asks = args.questions
			? args.questions.map((q) => prepare(singleLine(q.id), q.question, q.options, q.allowOther ?? true))
			: [prepare("question", args.question ?? "", args.options)];
		if (new Set(asks.map((ask) => ask.id)).size !== asks.length) throw new Error("Provide distinct question ids.");
		const inline = ctx.mode === "tui" && (asks.length > 1 || asks[0].options.length > 0);
		const answers = inline
			? await ctx.ui.custom<Answers | undefined>(inlineDialog(asks, signal), {
					blocked: { kind: "question", message: titleOf(asks, asks[0]) },
				})
			: await askInSequence(asks, ctx.ui, signal);
		signal?.throwIfAborted();
		if (args.questions) {
			const details = { answers: asks.map((ask) => ({ id: ask.id, ...answers?.get(ask.id) })) };
			return { content: [{ type: "text", text: JSON.stringify(details) }], details };
		}
		const answer = answers?.get(asks[0].id);
		const details = answer ? { answered: true, ...answer } : { answered: false };
		return { content: [{ type: "text", text: JSON.stringify(details) }], details };
	},
} satisfies ToolDefinition<typeof questionSchema>;
