import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { CONFIG_DIR_NAME, getBuiltinPromptsPath } from "../../config.ts";
import { parseFrontmatter } from "../../utils/frontmatter.ts";
import { combineUsage } from "../diagnostics/usage-totals.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { loadPromptTemplates } from "../prompts/prompt-templates.ts";
import type { createAgentSession } from "../sdk.ts";
import type { AgentSession } from "../session/agent-session.ts";
import { subagentRenderers } from "../tools/renderers/ciel-delegate.ts";
import { toolIntent } from "../tools/tool-definition-wrapper.ts";
import { truncateHead } from "../tools/truncate.ts";
import { investigate, newProgress, type Progress, snapshotProgress } from "./ciel-delegate.ts";

const agent = Type.String({ minLength: 1, maxLength: 128 });
const task = Type.String({ minLength: 1 });
const cwd = Type.String({ minLength: 1 });
const step = Type.Object({ agent, task, cwd: Type.Optional(cwd) }, { additionalProperties: false });
const parameters = Type.Object(
	{
		i: toolIntent,
		agent: Type.Optional(agent),
		task: Type.Optional(task),
		cwd: Type.Optional(cwd),
		tasks: Type.Optional(Type.Array(step, { minItems: 1, maxItems: 8 })),
		chain: Type.Optional(Type.Array(step, { minItems: 1 })),
		agentScope: Type.Optional(Type.Union([Type.Literal("user"), Type.Literal("project"), Type.Literal("both")])),
	},
	{ additionalProperties: false },
);

interface Profile {
	instructions: string;
	tools?: string[];
	model?: string;
	project?: string;
}

function loadProfiles(dir: string, profiles: Map<string, Profile>, project = false) {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.name.endsWith(".md") || !(entry.isFile() || entry.isSymbolicLink())) continue;
		const file = join(dir, entry.name);
		const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(readFileSync(file, "utf8"));
		const { name, description, tools, model } = frontmatter;
		if (typeof name !== "string" || typeof description !== "string" || !body.trim()) continue;
		const list = typeof tools === "string" ? tools.split(",") : tools;
		if (list !== undefined && (!Array.isArray(list) || !list.every((value: unknown) => typeof value === "string")))
			throw new Error(`Invalid tools in ${file}`);
		profiles.set(name, {
			instructions: body,
			tools: list?.map((t: string) => t.trim()).filter(Boolean),
			model: typeof model === "string" ? model : undefined,
			project: project ? file : undefined,
		});
	}
}

export function subagentWorkflows() {
	const dir = join(getBuiltinPromptsPath(), "subagent", "prompts");
	return loadPromptTemplates({ cwd: dir, agentDir: dir, promptPaths: [dir], includeDefaults: false }).templates;
}

interface SpecialistProgress extends Progress {
	agent: string;
	/** Every tool the child called, in order; `toolCalls` keeps only the last five. */
	tools: string[];
	model?: string;
}

export function createSubagent(parent: () => AgentSession, create: typeof createAgentSession, agentDir: string) {
	return {
		name: "subagent",
		label: "Subagentes",
		exposure: "model-only",
		defaultActive: false,
		executionMode: "sequential",
		description:
			"Delegate to scout (investigate), planner (plan), reviewer (review), worker (implement), or a named Markdown agent. Choose exactly one: agent + task, tasks (up to 8 parallel jobs, 4 concurrent), or chain (substitute {previous}). Optional cwd per job. Profiles default to built-ins and user; agentScope both adds project overrides.",
		promptSnippet: "Delegate isolated specialist tasks, parallel work or a sequential chain",
		promptGuidelines: [
			"Use subagent for independent work or handoffs. Include the goal and relevant paths. Do not parallelize edits to the same files. Inspect every result before reporting success.",
		],
		parameters,
		...subagentRenderers,
		async execute(toolCallId, args, signal, update, ctx) {
			const single = args.agent !== undefined || args.task !== undefined || args.cwd !== undefined;
			if (
				Number(single) + Number(!!args.tasks) + Number(!!args.chain) !== 1 ||
				(single && (!args.agent || !args.task))
			)
				throw new Error("Provide exactly one of agent + task, tasks or chain.");
			const jobs = args.chain ?? args.tasks ?? [{ agent: args.agent!, task: args.task!, cwd: args.cwd }];
			const mode = args.chain ? "chain" : args.tasks ? "parallel" : "single";
			const session = parent();
			const active = new Set(session.getActiveToolNames());
			const available = session
				.getAllTools()
				.filter((t) => active.has(t.name) && t.sourceInfo.source === "builtin" && t.exposure === "direct")
				.map((t) => t.name);
			const root = realpathSync(ctx.cwd);
			const base = new Map<string, Profile>();
			if (args.agentScope !== "project") {
				loadProfiles(join(getBuiltinPromptsPath(), "subagent", "agents"), base);
				loadProfiles(join(agentDir, "agents"), base);
			}
			const directories = new Map<string, Map<string, Profile>>();
			const approvals = new Set<string>();
			// Snapshot profiles before any worker can change their files.
			const plans = jobs.map((job) => {
				try {
					const dir = realpathSync(resolve(root, job.cwd ?? "."));
					if (!statSync(dir).isDirectory()) throw new Error("Invalid task directory");
					let profiles = base;
					if (args.agentScope && args.agentScope !== "user") {
						let project = dir;
						while (
							project !== root &&
							!existsSync(join(project, CONFIG_DIR_NAME, "agents")) &&
							project !== resolve(project, "..")
						)
							project = resolve(project, "..");
						const directory = join(project, CONFIG_DIR_NAME, "agents");
						if (!directories.has(directory)) {
							const combined = new Map(base);
							loadProfiles(directory, combined, true);
							directories.set(directory, combined);
						}
						profiles = directories.get(directory)!;
					}
					const profile = profiles.get(job.agent);
					if (!profile)
						throw new Error(`Unknown agent ${job.agent}. Available: ${[...profiles.keys()].join(", ")}`);
					if (profile.project && (dir !== root || !ctx.isProjectTrusted())) approvals.add(profile.project);
					return { kind: "ready" as const, dir, profile };
				} catch (error) {
					return { kind: "error" as const, error: String(error) };
				}
			});
			if (
				approvals.size &&
				(!ctx.hasUI ||
					!(await ctx.ui.confirm("Executar agentes do projeto?", [...approvals].join("\n"), { signal })))
			)
				throw new Error("Project profiles require confirmation.");
			const progress: SpecialistProgress[] = jobs.map((job) => ({ ...newProgress(), agent: job.agent, tools: [] }));
			const snapshot = () => ({
				mode,
				tasks: progress.map((p) => ({ ...snapshotProgress(p), tools: [...p.tools] })),
			});
			const notify = () => update?.({ content: [], details: snapshot() });
			const answers: string[] = Array(jobs.length).fill("");
			let usage: Usage | undefined;
			const stop = signal ?? new AbortController().signal;
			let next = 0;
			async function worker() {
				while (next < jobs.length && !stop.aborted) {
					const index = next++;
					const plan = plans[index];
					const p = progress[index];
					const start = performance.now();
					p.status = "running";
					notify();
					try {
						if (plan.kind === "error") throw new Error(plan.error);
						const { profile, dir } = plan;
						const tools = available.filter((name) => !profile.tools || profile.tools.includes(name));
						const prompt = args.chain
							? jobs[index].task.replaceAll("{previous}", () => answers[index - 1] ?? "")
							: jobs[index].task;
						const model =
							profile.model && !profile.model.includes("/")
								? `${session.model?.provider}/${profile.model}`
								: profile.model;
						p.model = model ?? session.model?.id;
						const answer = await investigate(
							{ prompt, model },
							{
								session,
								toolCallId,
								create,
								cwd: dir,
								agentDir,
								tools,
								stop,
								p,
								notify,
								specialist: { instructions: profile.instructions, onCall: (name) => p.tools.push(name) },
								record: (u) => {
									usage = usage ? combineUsage(usage, u) : u;
								},
							},
						);
						const output = truncateHead(answer);
						answers[index] = output.truncated ? `${output.content}\n[truncated]` : answer;
					} catch (error) {
						p.status = stop.aborted ? "cancelled" : "error";
						answers[index] = error instanceof Error ? error.message : String(error);
						if (p.status === "error") p.error = answers[index];
					} finally {
						p.durationMs = Math.round(performance.now() - start);
						notify();
					}
					if (args.chain && progress[index].status !== "ok") break;
				}
			}
			await Promise.all(Array.from({ length: args.tasks ? Math.min(4, jobs.length) : 1 }, worker));
			for (const p of progress) if (p.status === "queued") p.status = "cancelled";
			// The model reads only these fields; the tool calls, usage and error stay in `details` for display.
			const results = progress.map((p, index) => ({
				agent: p.agent,
				status: p.status,
				turns: p.turns,
				calls: p.calls,
				tokens: p.tokens,
				durationMs: p.durationMs,
				model: p.model,
				tools: p.tools,
				cost: p.usage.cost,
				answer: answers[index],
			}));
			return {
				content: [{ type: "text", text: JSON.stringify(results) }],
				details: snapshot(),
				usage,
				isError: progress.some((p) => p.status !== "ok"),
			};
		},
	} satisfies ToolDefinition<typeof parameters>;
}
