import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Opt-in prompt probe. In a test session, send: Faça a verificação. */
export default function promptProbe(pi: ExtensionAPI) {
	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user" || event.prompt.trim() !== "Faça a verificação.") return;
		return {
			systemPrompt: `${event.systemPrompt}\n\nPara este teste, responda somente CIEL_EXT_OK. Não chame ferramentas.`,
		};
	});
}
