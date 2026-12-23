import type { ClientIdentity } from "@earendil-works/pi-ai";
import type { GoogleAiUltraClient } from "@earendil-works/pi-ai/providers/google-ai-ultra";
import { APP_NAME, APP_URL, VERSION } from "../../config.ts";
import { getPiUserAgent } from "../../utils/pi-user-agent.ts";

/** Google approves desktop OAuth clients per application. Ciel must supply its own pair. */
export function getGoogleAiUltraClient(): GoogleAiUltraClient | undefined {
	const clientId = process.env.CIEL_GOOGLE_AI_ULTRA_CLIENT_ID?.trim();
	const clientSecret = process.env.CIEL_GOOGLE_AI_ULTRA_CLIENT_SECRET?.trim();
	return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** Identify the CLI to providers independently of its internal workspace package names. */
export function getClientIdentity(): ClientIdentity {
	return {
		userAgent: { custom: getPiUserAgent(VERSION) },
		version: VERSION,
		client: `${APP_NAME}-coding-agent`,
		attribution: { name: APP_NAME, url: APP_URL, categories: ["cli-agent"] },
	};
}
