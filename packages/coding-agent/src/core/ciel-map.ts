// One lazy project map per session. Neither the root nor the profile is a tool argument.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { getPackageDir } from "../config.ts";
import { ExecutorConnection } from "./executor-connection.ts";
import type { ToolDefinition } from "./extensions/index.ts";
import { mapRenderers } from "./tools/renderers/ciel-map.ts";
import { toolIntent } from "./tools/tool-definition-wrapper.ts";

const schema = Type.Object(
	{
		i: toolIntent,
		action: Type.Union(
			["overview", "files", "symbols", "inspect", "deps", "impact", "trace", "orphans", "history", "diff"].map(
				(name) => Type.Literal(name),
			),
		),
		path: Type.Optional(
			Type.String({
				maxLength: 4096,
				description:
					"Relative file or workspace for inspect/deps/impact, start file for trace, optional directory filter for files/symbols/orphans.",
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
		if (!existsSync(join(getPackageDir(), "../env/daemon/target/debug", daemon))) return false;
		return [".git", "go.mod", "package.json", "pyproject.toml", "Cargo.toml"].some((name) =>
			existsSync(join(cwd, name)),
		);
	}

	readonly tool = {
		name: "ciel_map",
		label: "Índice interno do Ciel",
		description:
			"Query Ciel's internal code index. It refreshes on demand and does not generate Project Map reports. overview summarizes directories; files and symbols locate paths and exports; inspect summarizes one file or workspace; deps follows dependencies, impact follows consumers, trace finds a shortest import chain. orphans are candidates only. history and diff refer to local scans, not commits. Use nextOffset to page.",
		promptSnippet: "Locate files and symbols and follow imports in Ciel's internal code index.",
		promptGuidelines: [
			"Prefer read or targeted grep for a known location. Use ciel_map for unclear scope: 'symbols' with query, then 'impact' for consumers or 'deps' for dependencies. Use 'trace' with path and to for an indirect import chain. Rust coverage is partial: check use groups, custom module paths and macros in source.",
			"Map results are static. A wrapper with no known consumers may still be used dynamically. Verify candidates in source. Before concluding something is absent, follow nextOffset via offset on relevant pages and confirm with a targeted search or direct read.",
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
						throw new Error("Project map unavailable. Check make build-executor.", { cause: error });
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
