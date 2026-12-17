// What a lab scenario is: a prompt, the tools the agent gets (fake MCP servers from the real catalog, or the user's
// real MCP config), the answers of the fake tools, and a check of the final answer.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";
import type { McpServerSpec } from "./catalog.ts";

const loader = createJiti(import.meta.url);

/** Load a bundled scenario by name or a custom scenario by its module path. */
export async function loadScenario(name: string): Promise<{ path: string; scenario: Scenario }> {
	const path = existsSync(name) ? resolve(name) : join(import.meta.dirname, "scenarios", `${name}.ts`);
	if (!existsSync(path)) throw new Error(`no scenario ${name} (scenarios/<name>.ts or a path)`);
	return { path, scenario: await loader.import<Scenario>(path, { default: true }) };
}

/** Answers one call of a fake MCP tool with its structured content; a throw becomes an MCP error result. */
export type Handler = (args: Record<string, unknown>) => unknown;

export type Scenario = {
	/** What the scenario checks, one line. */
	description: string;
	/** The user's message. */
	prompt: string;
	/**
	 * Fake MCP servers from the catalog: "all" (42 servers, about 1,200 tools) or server names. Without it the run uses
	 * the MCP servers and accounts of the selected test profile.
	 */
	catalog?: "all" | readonly string[];
	/** More fake servers, for tools the catalog does not have. */
	servers?: readonly McpServerSpec[];
	/**
	 * pi's `--tools`. Default with fake servers: `codemode,mcp__*`, so the model cannot check the fake world against the
	 * real one with `bash` and `curl` (and then trust the real one). Default without: `+codemode` (the usual tools).
	 */
	tools?: string;
	/**
	 * Fake tools offered to the model directly (exposure `direct`), by `server/tool`, so it can call them both as tools
	 * and from scripts. The others are `deferred`, as pi's MCP extension registers them by default.
	 */
	direct?: readonly string[];
	/** Answers of fake tools, by `server/tool`. Fake tools without one fail with "not connected". */
	handlers?: Readonly<Record<string, Handler>>;
	/** Files written into the run's working directory (by relative path) before the runs, for scenarios with `bash`. */
	files?: Readonly<Record<string, string>>;
	/** `true` when the final answer is right, else why not. */
	check: (answer: string) => true | string;
};
