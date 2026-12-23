import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { getAgentDir } from "../../../config.ts";

export interface SavedPlan {
	id: string;
	title: string;
	path: string;
	scope: "library" | "project";
	updatedAt: number;
}

export interface PlanSaveOptions {
	cwd?: string;
	agentDir?: string;
	name?: string;
	now?: Date;
}

function normalizeText(text: string): string {
	return `${text.trim()}\n`;
}

function projectKey(cwd: string): string {
	let resolved = resolve(cwd);
	try {
		resolved = realpathSync(cwd);
	} catch {
		// Keep the resolved path when the directory no longer exists.
	}
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Match the Go profile layout: ~/.ciel/agent/projects/<sha256(cwd)>. */
export function getProjectDataDir(cwd: string = process.cwd(), agentDir: string = getAgentDir()): string {
	const hash = createHash("sha256").update(projectKey(cwd)).digest("hex");
	return join(agentDir, "projects", hash);
}

export function getPlansDir(cwd?: string, agentDir?: string): string {
	return join(getProjectDataDir(cwd, agentDir), "plans");
}

export function extractPlanTitle(markdown: string): string {
	for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
		const value = line.trim();
		if (!value) continue;
		const heading = value.match(/^#{1,6}\s+(.+?)\s*#*$/);
		if (heading?.[1]) return heading[1].replace(/[*_`~]/g, "").trim();
		const plain = value
			.replace(/^[-*+>\d.\s]+/, "")
			.replace(/[*_`~]/g, "")
			.trim();
		if (plain) return plain;
	}
	return "Plano";
}

export function planSlug(title: string, maxLength = 64): string {
	const slug = title
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, maxLength)
		.replace(/-+$/g, "");
	return slug || "plano";
}

const numberedHeading = /^##[ \t]+\d+[ \t]+—[ \t]+\S/m;

/** Plans carry structured headings; this distinguishes them from ordinary assistant replies. */
export function isPlanMarkdown(markdown: string): boolean {
	if (/^#[ \t]+\S/.test(markdown.trimStart()) && numberedHeading.test(markdown)) return true;
	return (
		/(?:^|\n)#{1,6}\s+\S/.test(markdown) &&
		/(?:^|\n)#{1,6}\s*(?:Fase|Phase|Etapa|Step|Objetivo|Objective|Goal|Plano|Plan|Crit[ée]rios?\s+de\s+aceite|Acceptance\s+Criteria)\b/i.test(
			markdown,
		)
	);
}

/** Automatic persistence is stricter than display: require a title and populated numbered phases. */
export function isCompletePlan(markdown: string): boolean {
	const lines = markdown.trim().split(/\r?\n/);
	if (!/^#\s+\S/.test(lines[0])) return false;
	let fence: string | undefined;
	let inPhase = false;
	let hasSteps = false;
	let phases = 0;
	for (const line of lines) {
		const trimmed = line.trim();
		if (fence) {
			if (trimmed.startsWith(fence) && /^(`+|~+)$/.test(trimmed)) fence = undefined;
			continue;
		}
		fence = trimmed.match(/^(`{3,}|~{3,})/)?.[1];
		if (fence) continue;
		if (/^#{1,2}\s/.test(line)) {
			if (inPhase && !hasSteps) return false;
			inPhase = numberedHeading.test(line) || /^##\s+(?:Fase|Phase|Etapa|Step)\s+\d+\b/i.test(line);
			if (inPhase) phases++;
			hasSteps = false;
		} else if (inPhase && !trimmed.startsWith("#") && /[\p{L}\p{N}]/u.test(trimmed) && !trimmed.endsWith("?")) {
			hasSteps = true;
		}
	}
	return !fence && phases > 0 && (!inPhase || hasSteps);
}

function splitTableRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim());
}

function isTableDelimiter(line: string): boolean {
	const cells = splitTableRow(line);
	return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

/**
 * Render plan Markdown for the terminal: phases get separators and wide tables become
 * compact cards when the terminal is narrow or the table would overflow.
 */
export function transformPlanMarkdown(markdown: string, availableWidth: number): string {
	if (!isPlanMarkdown(markdown)) return markdown;
	const source = markdown.replace(/\r\n?/g, "\n").split("\n");
	const output: string[] = [];
	let fence: string | undefined;
	const pushBlank = () => {
		if (output.length > 0 && output[output.length - 1] !== "") output.push("");
	};
	for (let index = 0; index < source.length; index++) {
		const line = source[index] ?? "";
		const trimmed = line.trim();
		if (fence) {
			output.push(line);
			if (trimmed.startsWith(fence) && /^(`+|~+)$/.test(trimmed)) fence = undefined;
			continue;
		}
		const opening = trimmed.match(/^(`{3,}|~{3,})/);
		if (opening) {
			fence = opening[1];
			output.push(line);
			continue;
		}
		if (trimmed.startsWith("|") && index + 1 < source.length && isTableDelimiter(source[index + 1] ?? "")) {
			const headers = splitTableRow(line);
			const rawLines = [line, source[index + 1] ?? ""];
			const bodyRows: string[][] = [];
			const widths = headers.map((header) => visibleWidth(header));
			index += 2;
			while (index < source.length) {
				const rowLine = source[index] ?? "";
				if (!rowLine.trim().startsWith("|")) {
					index--;
					break;
				}
				rawLines.push(rowLine);
				const cells = splitTableRow(rowLine);
				if (cells.some(Boolean)) {
					bodyRows.push(cells);
					for (let column = 0; column < cells.length; column++) {
						widths[column] = Math.max(widths[column] ?? 0, visibleWidth(cells[column] ?? ""));
					}
				}
				index++;
			}
			const naturalWidth = widths.reduce((sum, width) => sum + width, 0) + widths.length * 3 + 1;
			if (availableWidth >= 96 && naturalWidth <= availableWidth) {
				output.push(...rawLines);
				continue;
			}
			if (bodyRows.length > 0) {
				pushBlank();
				for (const cells of bodyRows) {
					const first = cells[0] || headers[0] || "";
					const second = cells[1] ?? "";
					output.push(`- **${first}**${second ? ` — ${second}` : ""}`);
					for (let column = 2; column < Math.max(cells.length, headers.length); column++) {
						const cell = cells[column];
						if (cell) output.push(`  - ${headers[column] ?? "Detalhe"}: ${cell}`);
					}
				}
				output.push("");
			}
			continue;
		}
		const phaseHeading = line.match(/^##\s+(?:Fase|Phase|Etapa|Step)\b/i);
		if (phaseHeading || numberedHeading.test(line)) {
			pushBlank();
			output.push("---", "");
			output.push(line);
			continue;
		}
		if (/^###\s+/.test(line)) {
			pushBlank();
			output.push(line);
			continue;
		}
		output.push(line);
	}
	return output
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}

function writePlan(directory: string, base: string, content: string): string {
	mkdirSync(directory, { recursive: true });
	for (let suffix = 1; ; suffix++) {
		const name = suffix === 1 ? `${base}.md` : `${base}-${suffix}.md`;
		const candidate = join(directory, name);
		try {
			writeFileSync(candidate, content, { encoding: "utf-8", flag: "wx" });
			return candidate;
		} catch (error) {
			if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
		}
		try {
			if (readFileSync(candidate, "utf-8") === content) return candidate;
		} catch {
			// Try the next name if the existing entry is unreadable.
		}
	}
}

export function savePlan(markdown: string, options: PlanSaveOptions = {}): SavedPlan {
	const content = normalizeText(markdown);
	const now = options.now ?? new Date();
	const title = extractPlanTitle(content);
	const slug = planSlug(options.name || title);
	const directory = getPlansDir(options.cwd ?? process.cwd(), options.agentDir ?? getAgentDir());
	const day = now.toISOString().slice(0, 10);
	// Replaying a plan on another day must not create a new dated copy.
	if (!options.name && existsSync(directory)) {
		const pattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${slug}(?:-\\d+)?\\.md$`);
		for (const file of readdirSync(directory, { withFileTypes: true })) {
			if (!file.isFile() || !pattern.test(file.name)) continue;
			const path = join(directory, file.name);
			if (readFileSync(path, "utf-8") === content) {
				return { id: slug, title, path, scope: "library", updatedAt: statSync(path).mtimeMs };
			}
		}
	}
	const path = writePlan(directory, `${day}-${slug}`, content);
	return { id: slug, title, path, scope: "library", updatedAt: now.getTime() };
}

export function exportPlan(markdown: string, options: PlanSaveOptions = {}): SavedPlan {
	const content = normalizeText(markdown);
	const now = options.now ?? new Date();
	const title = extractPlanTitle(content);
	const slug = planSlug(options.name || title);
	const directory = join(options.cwd ?? process.cwd(), "plan");
	const path = writePlan(directory, slug, content);
	return { id: slug, title, path, scope: "project", updatedAt: now.getTime() };
}

function readPlanMeta(path: string, scope: SavedPlan["scope"], fallbackTitle: string): SavedPlan | undefined {
	try {
		const stat = statSync(path);
		if (!stat.isFile()) return undefined;
		const title = extractPlanTitle(readFileSync(path, "utf-8"));
		return {
			id: fallbackTitle.replace(/\.md$/, ""),
			title: title || fallbackTitle.replace(/\.md$/, ""),
			path,
			scope,
			updatedAt: stat.mtimeMs,
		};
	} catch {
		return undefined;
	}
}

export function listPlans(cwd: string = process.cwd(), agentDir: string = getAgentDir()): SavedPlan[] {
	const result: SavedPlan[] = [];
	const collect = (directory: string, scope: SavedPlan["scope"]) => {
		if (!existsSync(directory)) return;
		for (const file of readdirSync(directory)
			.filter((name) => name.endsWith(".md"))
			.sort()) {
			const plan = readPlanMeta(join(directory, file), scope, file);
			if (plan) result.push(plan);
		}
	};
	collect(getPlansDir(cwd, agentDir), "library");
	collect(join(cwd, "plan"), "project");
	return result.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
}

export function readPlanFile(path: string): string {
	const stat = statSync(path);
	if (!stat.isFile()) {
		throw new Error(`O caminho não é um arquivo de plano: ${path}`);
	}
	return readFileSync(path, "utf-8");
}

export function resolveSavedPlan(
	argument: string,
	cwd: string = process.cwd(),
	agentDir: string = getAgentDir(),
): { path: string; title: string; text: string } | undefined {
	const query = argument.trim();
	if (!query) return undefined;
	const lower = query.toLowerCase();
	const fromList = listPlans(cwd, agentDir).find(
		(plan) =>
			plan.path === query ||
			plan.id.toLowerCase() === lower ||
			plan.id.toLowerCase().endsWith(`-${lower}`) ||
			plan.title.toLowerCase().includes(lower),
	);
	if (fromList) {
		return { path: fromList.path, title: fromList.title, text: readPlanFile(fromList.path) };
	}
	const candidate = resolve(cwd, query);
	if (existsSync(candidate) && statSync(candidate).isFile()) {
		const text = readPlanFile(candidate);
		return { path: candidate, title: extractPlanTitle(text), text };
	}
	return undefined;
}

export function formatPlansList(plans: readonly SavedPlan[]): string {
	if (plans.length === 0) {
		return "Nenhum plano salvo. Use /plano salvar para guardar o plano atual.";
	}
	return plans
		.map(
			(plan, index) =>
				`${index + 1}. ${plan.title} · ${plan.scope === "project" ? "projeto" : "pessoal"} · ${plan.path}`,
		)
		.join("\n");
}
