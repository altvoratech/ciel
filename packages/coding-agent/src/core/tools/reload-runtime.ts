import { Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const parameters = Type.Object({ i: toolIntent }, { additionalProperties: false });

export function createReloadRuntimeTool(requestReload: () => void) {
	return {
		name: "reload_runtime",
		label: "Recarregar runtime",
		exposure: "model-only",
		defaultActive: false,
		executionMode: "sequential",
		description: "End this run and reload session resources once idle. Does not rebuild or restart Ciel.",
		promptSnippet: "Request a session resource reload after the current run",
		promptGuidelines: [
			"Call reload_runtime only when the user requests a reload, as the last action. Report a request, not a completed reload.",
		],
		parameters,
		async execute(_id, _args, signal) {
			signal?.throwIfAborted();
			requestReload();
			return {
				content: [{ type: "text", text: "Reload requested for the end of this run." }],
				details: { requested: true },
				terminate: true,
			};
		},
	} satisfies ToolDefinition<typeof parameters>;
}
