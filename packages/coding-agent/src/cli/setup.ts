import { APP_NAME } from "../config.ts";
import { configureHttpDispatcher } from "../core/settings/http-dispatcher.ts";

export function setupCli(): void {
	process.title = APP_NAME;
	process.env.CIEL_CODING_AGENT = "true";
	process.env.AI_AGENT = APP_NAME;
	// The shared runtime reads PI_OFFLINE, including in child processes.
	if (process.env.CIEL_OFFLINE !== undefined) process.env.PI_OFFLINE = process.env.CIEL_OFFLINE;
	process.emitWarning = (() => {}) as typeof process.emitWarning;

	// Configure undici before provider SDKs issue requests. Settings are applied
	// once SettingsManager has loaded global/project configuration.
	configureHttpDispatcher();
}
