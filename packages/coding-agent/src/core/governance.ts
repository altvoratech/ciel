// One private Go evaluator and one review queue per AgentSession.
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { getAgentDir, getPackageDir } from "../config.ts";
import { attachJsonlLineReader, serializeJsonLine } from "../modes/rpc/jsonl.ts";
import type { CielPreferences } from "./ciel-mode.ts";
import type { ExtensionUIContext } from "./extensions/index.ts";
import type { SessionManager } from "./session-manager.ts";
import { resolveReadPath, resolveToCwd } from "./tools/path-utils.ts";

interface Call {
	tool: string;
	builtin?: boolean;
	toolCallId: string;
	parentToolCallId?: string;
	cwd: string;
	projectCwd?: string;
	input: unknown;
	prefix?: string;
	destructive?: boolean;
	program?: { executable: string; args: string[]; timeout: number };
}

interface Finding {
	id: string;
	rule: string;
	reasonCode: string;
	reason: string;
	detail: string;
}

interface Decision {
	ids: string[];
	refused: boolean;
	explicit?: boolean;
}

interface Reply {
	id: number;
	status: string;
	findings?: Finding[];
	entry?: Decision;
}

const unavailable = "Ciel policy unavailable. Nothing was executed. Check `make build`.";
const cancelled = "Approval was not completed. Nothing was executed.";
const decisionType = "ciel-aprovacao";
const idPattern = /^[a-f0-9]{20}$/;

const reviewReasons = new Map<string, [risk: string, reason: string]>([
	["mcp", ["Operação externa", "A chamada será enviada ao servidor MCP."]],
	["powershell", ["Execução de comandos", "O PowerShell exige revisão interativa."]],
	["sudo", ["Privilégios elevados", "Execução como root com autenticação local."]],
	["fora-do-projeto", ["Alteração fora do projeto", "O destino está fora da pasta do projeto."]],
	["arquivo-gerado", ["Perda de alterações", "Arquivo gerado. Prefira executar o gerador."]],
	["exclusao-versionada", ["Exclusão de arquivos", "Os arquivos estão sob controle de versão."]],
	["exclusao-nao-versionada", ["Perda de dados", "Exclusão recursiva forçada de arquivos não versionados."]],
	["pular-portoes", ["Verificações ignoradas", "O comando Git ignora os hooks do projeto."]],
	["git-commit", ["Alteração do histórico local", "O commit pode incluir alterações já preparadas no índice."]],
	["git-push", ["Publicação no remoto", "O push envia referências ao repositório remoto."]],
	["push-forcado", ["Sobrescrita do histórico remoto", "O push forçado pode substituir alterações de terceiros."]],
	[
		"script-indireto",
		[
			"Execução indireta",
			"O script pode alterar arquivos ou executar comandos que a análise de Bash não consegue verificar.",
		],
	],
	["destrutivo", ["Perda de dados", "A operação pode ser irreversível."]],
	["permission-gate", ["Alteração de arquivos", "Remoção recursiva ou alteração de permissões."]],
	["find-shell", ["Execução de comandos", "O find executará um shell para os caminhos encontrados."]],
	["git-discard", ["Perda de alterações locais", "O Git pode descartar ou retirar alterações da árvore de trabalho."]],
]);

function quoted(value: string): string {
	return JSON.stringify(value).replace(
		/[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu,
		(c) => `\\u{${c.codePointAt(0)?.toString(16)}}`,
	);
}

function isDecision(data: unknown): data is Decision {
	return (
		typeof data === "object" &&
		data !== null &&
		"refused" in data &&
		typeof data.refused === "boolean" &&
		"ids" in data &&
		Array.isArray(data.ids) &&
		data.ids.length > 0 &&
		data.ids.every((id: unknown) => typeof id === "string" && idPattern.test(id))
	);
}

function isFinding(value: unknown): value is Finding {
	return (
		typeof value === "object" &&
		value !== null &&
		"id" in value &&
		typeof value.id === "string" &&
		idPattern.test(value.id) &&
		"rule" in value &&
		typeof value.rule === "string" &&
		"reasonCode" in value &&
		typeof value.reasonCode === "string" &&
		"reason" in value &&
		typeof value.reason === "string" &&
		"detail" in value &&
		typeof value.detail === "string"
	);
}

function parseReply(line: string, id: number): Reply {
	const value: unknown = JSON.parse(line);
	if (
		typeof value !== "object" ||
		!value ||
		!("id" in value) ||
		value.id !== id ||
		!("status" in value) ||
		typeof value.status !== "string"
	) {
		throw new Error(unavailable);
	}
	const reply: Reply = { id, status: value.status };
	if ("findings" in value) {
		if (!Array.isArray(value.findings) || !value.findings.length || !value.findings.every(isFinding)) {
			throw new Error(unavailable);
		}
		reply.findings = value.findings;
	}
	if ("entry" in value) {
		if (!isDecision(value.entry)) throw new Error(unavailable);
		reply.entry = value.entry;
	}
	return reply;
}

class Evaluator {
	readonly closed = new AbortController();
	private readonly child;
	private next = 0;
	private pending?: { resolve: (line: string) => void; reject: (error: Error) => void };

	constructor(root: string) {
		const binary = process.platform === "win32" ? "ciel-policy.exe" : "ciel-policy";
		const child = spawn(join(root, ".artifacts", binary), [], {
			stdio: ["pipe", "pipe", "ignore"],
			windowsHide: true,
		});
		this.child = child;
		child.once("error", () => this.close());
		child.once("exit", () => this.close());
		child.stdin.on("error", () => this.close());
		child.stdout.on("error", () => this.close());
		child.stdout.once("end", () => this.close());
		attachJsonlLineReader(child.stdout, (line) => {
			const pending = this.pending;
			this.pending = undefined;
			if (pending) pending.resolve(line);
			else this.close();
		});
	}

	close(): void {
		if (this.closed.signal.aborted) return;
		this.closed.abort();
		this.pending?.reject(new Error(unavailable));
		this.pending = undefined;
		this.child.kill("SIGKILL");
	}

	async request(body: object): Promise<Reply> {
		if (this.closed.signal.aborted || this.pending) throw new Error(unavailable);
		const id = ++this.next;
		const timer = setTimeout(() => this.close(), 5000);
		try {
			const line = await new Promise<string>((resolve, reject) => {
				this.pending = { resolve, reject };
				this.child.stdin.write(serializeJsonLine({ id, ...body }));
			});
			this.closed.signal.throwIfAborted();
			return parseReply(line, id);
		} catch {
			this.close();
			throw new Error(unavailable);
		} finally {
			clearTimeout(timer);
		}
	}
}

// Project schema-validated tool arguments onto the inspection protocol.
function operation(call: Call, root: string) {
	const { tool, cwd, input, destructive } = call;
	if (call.program) {
		const { executable, args, timeout } = call.program;
		return {
			tool,
			root,
			profile: resolve(getAgentDir()),
			cwd,
			path: executable,
			argv: args,
			command: `${timeout}s · argv: ${JSON.stringify(args)}`,
		};
	}
	const args = input && typeof input === "object" ? input : {};
	const raw =
		"path" in args ? args.path : "file_path" in args ? args.file_path : "filePath" in args ? args.filePath : "";
	let path = typeof raw === "string" ? raw : "";
	if (path && tool === "write") path = resolveToCwd(path, cwd);
	if (path && tool === "edit") path = resolveReadPath(path, cwd);
	let command = "command" in args && typeof args.command === "string" ? args.command : "";
	if (tool === "bash" && call.prefix) command = `${call.prefix}\n${command}`;
	return { tool, root, profile: resolve(getAgentDir()), cwd, path, command, destructive };
}

// A host may settle its selector after cancellation, or never settle it at all.
async function interruptible<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	const stop = Promise.withResolvers<never>();
	const abort = () => stop.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([task, stop.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

export class Governance {
	private readonly manager: SessionManager;
	private readonly preferences: CielPreferences;
	private readonly append: (type: string, data: object) => void;
	private worker?: Evaluator;
	private generation = new AbortController();
	private queue = Promise.resolve();
	private readonly root = resolve(getPackageDir(), "../..");
	private historyLeaf: string | null = null;
	private readonly decisions: Decision[] = [];

	constructor(manager: SessionManager, preferences: CielPreferences, append: (type: string, data: object) => void) {
		this.manager = manager;
		this.preferences = preferences;
		this.append = append;
	}

	close(): void {
		this.generation.abort();
		this.worker?.close();
	}

	changeBranch(): void {
		this.close();
		this.generation = new AbortController();
		this.queue = Promise.resolve();
		this.historyLeaf = null;
		this.decisions.length = 0;
	}

	private history(): Decision[] {
		// Parallel calls often have the same leaf. Only inspect newly appended entries.
		const leaf = this.manager.getLeafId();
		let cursor = leaf;
		const added: Decision[] = [];
		while (cursor && cursor !== this.historyLeaf) {
			const entry = this.manager.getEntry(cursor);
			if (!entry) throw new Error(unavailable);
			if (entry.type === "custom" && entry.customType === decisionType && isDecision(entry.data)) {
				const { ids, refused, explicit } = entry.data;
				added.push({ ids, refused, explicit: explicit === true });
			}
			cursor = entry.parentId;
		}
		if (cursor !== this.historyLeaf) this.decisions.length = 0;
		this.historyLeaf = leaf;
		this.decisions.push(...added.reverse());
		return this.decisions;
	}

	private enqueue<T>(signal: AbortSignal, run: (worker: Evaluator) => Promise<T>): Promise<T> {
		const task = this.queue.then(() => {
			signal.throwIfAborted();
			if (!this.worker || this.worker.closed.signal.aborted) this.worker = new Evaluator(this.root);
			return run(this.worker);
		});
		this.queue = task.then(
			() => {},
			() => {},
		);
		return interruptible(task, signal);
	}

	async reopen(id: string): Promise<boolean> {
		if (!idPattern.test(id)) return false;
		const signal = this.generation.signal;
		return this.enqueue(signal, async (worker) => {
			const reply = await worker.request({ type: "reopen", reopen: id, history: this.history() });
			signal.throwIfAborted();
			if (reply.status !== "reopened" || !reply.entry || reply.entry.refused) return false;
			this.append(decisionType, reply.entry);
			return true;
		});
	}

	/** An undefined reason authorizes this invocation only. */
	async check(call: Call, ui?: ExtensionUIContext, abort?: AbortSignal): Promise<string | undefined> {
		const generation = this.generation.signal;
		const signal = abort ? AbortSignal.any([generation, abort]) : generation;
		const { tool, toolCallId, parentToolCallId } = call;
		let findings: Finding[] = [];
		const record = (status: string, entry?: Decision) => {
			const rules = findings.map(({ rule, reason, id }) => ({ rule, reason, id }));
			this.append(entry ? decisionType : "ciel-decisao", {
				tool,
				toolCallId,
				parentToolCallId,
				status,
				rules,
				...entry,
			});
		};
		try {
			return await this.enqueue(signal, async (worker) => {
				const op = {
					...operation(call, this.root),
					mode: this.preferences.mode,
					builtin: call.builtin,
					projectCwd: call.projectCwd,
					permissionGate: process.env.CIEL_PERMISSION_GATE === "1",
					protectedPaths: process.env.CIEL_PROTECTED_PATHS === "1",
				};
				const reply = await worker.request({ type: "evaluate", call: op, history: this.history() });
				signal.throwIfAborted();
				if (!call.program && reply.status === "allow" && !reply.findings && !reply.entry) return;
				if (!reply.findings) throw new Error(unavailable);
				findings = reply.findings;
				switch (reply.status) {
					case "deny":
						record(reply.status);
						// Go sorts forbidden operations first: "reescrever" means nothing in the call is forbidden.
						return findings[0].reasonCode === "reescrever"
							? `Blocked by Ciel policy (rewrite the call): ${findings[0].reason}`
							: `Blocked by Ciel policy: ${findings[0].reason}`;
					case "prior":
					case "prior-refusal":
						record(reply.status);
						return reply.status === "prior"
							? "A prior block still applies. Do not retry this action."
							: "The user's earlier denial still applies. Do not retry this action.";
					case "ask":
					case "review":
						break;
					default:
						throw new Error(unavailable);
				}
				if (!ui) {
					record("no-ui");
					return "This action requires interactive approval. It was not executed.";
				}
				const dialog = AbortSignal.any([signal, worker.closed.signal, AbortSignal.timeout(120000)]);
				const lines = ["Aprovação necessária"];
				for (const finding of findings) {
					const [risk, reason] = reviewReasons.get(finding.reasonCode) ?? [
						quoted(finding.rule),
						quoted(finding.reason),
					];
					lines.push(`Risco: ${risk}`, `Motivo: ${reason}`);
					if (finding.detail && finding.detail !== op.path && finding.detail !== tool)
						lines.push(`Detalhe: ${quoted(finding.detail)}`);
				}
				if (op.path || !op.command) lines.push(`Alvo: ${quoted(op.path || tool)}`);
				lines.push(`Ferramenta: ${quoted(tool)}`, `Diretório: ${quoted(op.cwd)}`);
				if (op.command) {
					const label = tool === "bash" ? "Bash original" : "Comando";
					lines.push(`${op.path ? "" : "Alvo: "}${label}: ${quoted(op.command)}`);
				}
				const choice = await interruptible(
					ui.select(lines.join("\n"), ["refuse", "approve"], {
						dialog: { kind: "approval", tool },
						signal: dialog,
						blockedKind: "permission",
						timeout: 120000,
					}),
					dialog,
				);
				dialog.throwIfAborted();
				const answer = choice === "approve" || choice === "refuse" ? choice : "cancel";
				const result = await worker.request({ type: "answer", ticket: reply.id, answer });
				signal.throwIfAborted();
				if (answer === "approve" && result.status === "approved") {
					record(result.status);
					return;
				}
				if (answer === "refuse" && result.status === "refused" && result.entry?.refused) {
					record(result.status, result.entry);
					ui.notify(result.entry.ids.map((id) => `/ciel reabrir ${id}`).join("\n"), "warning");
					return "The user denied this action. Do not retry it.";
				}
				record(result.status);
				return cancelled;
			});
		} catch {
			if (!generation.aborted) record(signal.aborted ? "cancelled" : "unavailable");
			return signal.aborted ? cancelled : unavailable;
		}
	}
}
