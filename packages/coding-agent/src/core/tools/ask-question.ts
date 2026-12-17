import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { singleLine } from "./conversation.ts";
import { questionRenderers } from "./renderers/conversation.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const questionSchema = Type.Object(
	{
		i: toolIntent,
		question: Type.String({ minLength: 1, maxLength: 600 }),
		options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { minItems: 2, maxItems: 8 })),
	},
	{ additionalProperties: false },
);

const other = "Escrever outra resposta";

export const askQuestion = {
	name: "ask_question",
	label: "Pergunta",
	exposure: "model-only",
	executionMode: "sequential",
	description:
		"Ask one question. Omit options for free text. Never request secrets or use an answer as tool approval.",
	promptSnippet: "Clarify a material decision that cannot be inferred safely",
	promptGuidelines: [
		"If a question is skipped, leave the choice open and continue independent work without repeating it.",
	],
	parameters: questionSchema,
	...questionRenderers,
	async execute(_id, args, signal, _update, ctx) {
		signal?.throwIfAborted();
		const question = singleLine(args.question);
		const title = `Pergunta do modelo · ${question}`;
		const dialog = { signal, dialog: { kind: "question" as const } };
		const options = args.options?.map(singleLine);
		let answer: string | undefined;
		if (options) {
			if (new Set([...options, other]).size !== options.length + 1) throw new Error("Provide distinct choices.");
			answer = await ctx.ui.select(title, [...options, other], dialog);
			signal?.throwIfAborted();
		}
		if (!options || answer === other) {
			answer = await ctx.ui.input(title, "Sua resposta", dialog);
			signal?.throwIfAborted();
		}
		const result = answer?.trim() ? { answered: true, answer } : { answered: false };
		return {
			content: [{ type: "text", text: JSON.stringify(result) }],
			details: { question, ...result },
		};
	},
} satisfies ToolDefinition<typeof questionSchema>;
