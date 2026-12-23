// One lazy project map per session. Neither the root nor the profile is a tool argument.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Type } from "typebox";
import { getPackageDir } from "../../config.ts";
import { ExecutorConnection } from "../execution/executor-connection.ts";
import type { ToolDefinition } from "../extensions/index.ts";
import { mapRenderers } from "./renderers/ciel-map.ts";
import { toolIntent } from "./tool-definition-wrapper.ts";

const schema = Type.Object(
	{
		i: toolIntent,
		action: Type.Union(
			[
				"overview",
				"files",
				"symbols",
				"inspect",
				"deps",
				"impact",
				"trace",
				"docs",
				"orphans",
				"history",
				"diff",
				"validate",
				"changes",
				"migration",
				"boundaries",
				"broken-links",
				"broken-imports",
				"cycles",
				"hotspots",
				"duplicates",
				"coverage",
			].map((name) => Type.Literal(name)),
		),
		path: Type.Optional(
			Type.String({
				maxLength: 4096,
				description:
					"Relative file or workspace for inspect/deps/impact, file for docs (it may be deleted), start file for trace, optional directory filter for files/symbols/orphans.",
			}),
		),
		to: Type.Optional(Type.String({ maxLength: 4096, description: "Destination file for trace." })),
		query: Type.Optional(
			Type.String({ maxLength: 500, description: "Case-insensitive substring for files, symbols or orphans." }),
		),
		all: Type.Optional(Type.Boolean({ description: "Include transitive deps or impact." })),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		offset: Type.Optional(Type.Integer({ minimum: 0 })),
	},
	{ additionalProperties: false },
);

export class CielMap {
	private worker?: ExecutorConnection;
	private queue = Promise.resolve();
	private closed = false;

	close(): void {
		this.closed = true;
		this.worker?.close();
	}

	available(cwd: string): boolean {
		const daemon = process.platform === "win32" ? "pi-env.exe" : "pi-env";
		if (!existsSync(resolve(getPackageDir(), "../../bin", daemon))) return false;
		return [".git", "go.mod", "package.json", "pyproject.toml", "Cargo.toml"].some((name) =>
			existsSync(join(cwd, name)),
		);
	}

	readonly tool = {
		name: "ciel_map",
		label: "Índice interno do Ciel",
		description:
			"Query Ciel's internal index, refreshed on demand without generating Project Map reports. overview summarizes directories; files and symbols locate paths and exports; inspect summarizes one file or workspace; deps follows dependencies, impact follows consumers, trace finds a shortest import chain, docs lists the documents that link to a file (via file) or to its folder (via directory). orphans are candidates only. history and diff refer to local scans, not commits. changes compares HEAD, staging and disk; migration lists exact moves. validate checks Ciel root, boundaries and broken-links. Use broken-imports, cycles, hotspots, duplicates and coverage for structural review.",
		promptSnippet: "Locate files and symbols and follow imports in Ciel's internal code index.",
		promptGuidelines: [
			"Use ciel_map when scope is unclear. Start with symbols and query, then follow impact or deps. Pass nextOffset as offset for subsequent pages.",
			"Before finishing a code change, use docs on the changed files to find the documents to update.",
			"Static results can miss dynamic uses, Rust paths into other crates, custom module paths and macros. Check relevant pages and verify in source before concluding something is absent.",
		],
		parameters: schema,
		...mapRenderers,
		execute: async (_id, { i: _intent, ...args }, signal, _update, ctx) => {
			const task = this.queue.then(async () => {
				signal?.throwIfAborted();
				if (this.closed) throw new Error("Map closed");
				if (!this.worker || this.worker.closed) this.worker = new ExecutorConnection({ cwd: ctx.cwd });
				try {
					const { json } = await this.worker.request(args, { signal });
					return {
						content: [{ type: "text" as const, text: JSON.stringify(json) }],
						details: { action: args.action },
					};
				} catch (error) {
					signal?.throwIfAborted();
					if (this.worker.closed)
						throw new Error(
							`Project map unavailable. ${error instanceof Error ? error.message : String(error)}`,
							{ cause: error },
						);
					throw error;
				}
			});
			this.queue = task.then(
				() => {},
				() => {},
			);
			return task;
		},
	} satisfies ToolDefinition<typeof schema>;
}
