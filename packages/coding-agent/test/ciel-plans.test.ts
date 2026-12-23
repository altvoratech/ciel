import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	exportPlan,
	extractPlanTitle,
	formatPlansList,
	getPlansDir,
	isCompletePlan,
	isPlanMarkdown,
	listPlans,
	planSlug,
	readPlanFile,
	resolveSavedPlan,
	savePlan,
	transformPlanMarkdown,
} from "../src/core/session/modes/ciel-plans.ts";

const plan = `# Organização da TUI

## Objetivo

Deixar o trabalho legível.

## Fase 1 — Identidade

### Passos

| Passo | Ação | Verificação |
| --- | --- | --- |
| 1.1 | Criar tema | Abrir /settings |
| 1.2 | Ajustar barra | Testar em 80 colunas |

- Risco: nenhum.
`;

describe("Ciel plans", () => {
	let root: string | undefined;
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
		root = undefined;
	});

	it("extracts titles and creates stable slugs", () => {
		expect(extractPlanTitle(plan)).toBe("Organização da TUI");
		expect(planSlug("Organização da TUI!")).toBe("organizacao-da-tui");
		expect(planSlug("...")).toBe("plano");
		expect(isPlanMarkdown(plan)).toBe(true);
		expect(isPlanMarkdown("Uma resposta comum sem plano.")).toBe(false);
	});

	it("requires a real title and populated numbered phases outside code blocks for autosave", () => {
		expect(isCompletePlan(plan)).toBe(true);
		expect(isCompletePlan("# Design\r\n## Phase 1: UI\r\n- Render the panel.")).toBe(true);
		expect(isCompletePlan("# Teste\n## Etapa 2\nTestar.")).toBe(true);
		for (const text of [
			"Qual opção?",
			"# Plano\n## Objetivo\nDecidir.",
			"# Exemplo\n```md\n## Fase 1\nExemplo\n```",
			"## Fase 1\nPasso sem título",
			"# Plano\n## Fase 1\nQual arquivo?",
			`${plan}\n## Fase 2\n`,
			`${plan}\n~~~ts\nunfinished`,
		])
			expect(isCompletePlan(text)).toBe(false);
	});

	it("saves and renders numbered phases without requiring a translated keyword", () => {
		const text = "# 移行手順\n\n## 1 — 準備\n\n- 設定を確認する。";
		expect(isCompletePlan(text)).toBe(true);
		expect(transformPlanMarkdown(text, 80)).toContain("---\n\n## 1 — 準備");
		expect(isCompletePlan(`${text}\n## 2 — 検証`)).toBe(false);
	});

	it("saves in the profile project library and exports under project plan/", () => {
		root = mkdtempSync(join(tmpdir(), "ciel-plans-"));
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		mkdirSync(cwd, { recursive: true });
		const now = new Date("2026-12-17T12:00:00Z");
		const saved = savePlan(plan, { cwd, agentDir, now });
		expect(saved.path).toBe(join(getPlansDir(cwd, agentDir), "2026-12-17-organizacao-da-tui.md"));
		expect(readFileSync(saved.path, "utf-8")).toContain("# Organização da TUI");
		const again = savePlan(plan, { cwd, agentDir, now });
		expect(again.path).toBe(saved.path);
		const tomorrow = new Date("2026-12-18T12:00:00Z");
		expect(savePlan(plan, { cwd, agentDir, now: tomorrow }).path).toBe(saved.path);
		expect(savePlan(plan, { cwd: root, agentDir, now: tomorrow }).path).not.toBe(saved.path);
		const changed = savePlan(plan.replace("Deixar", "Manter"), { cwd, agentDir, now });
		expect(changed.path).toBe(join(getPlansDir(cwd, agentDir), "2026-12-17-organizacao-da-tui-2.md"));
		expect(saved.path.startsWith(join(agentDir, "projects"))).toBe(true);

		const exported = exportPlan(plan, { cwd, now });
		expect(exported.path).toBe(join(cwd, "plan", "organizacao-da-tui.md"));
		writeFileSync(join(cwd, "plan", "manual.md"), "# Plano manual\n\n## Fase 1\n");
		const listed = listPlans(cwd, agentDir);
		expect(listed.map((entry) => entry.path)).toContain(join(cwd, "plan", "manual.md"));
		expect(listed.map((entry) => entry.path)).toContain(join(cwd, "plan", "organizacao-da-tui.md"));
		expect(listed.some((entry) => entry.path === saved.path)).toBe(true);
	});

	it("renders phases as separators and turns wide tables into compact cards", () => {
		const rendered = transformPlanMarkdown(plan, 70);
		expect(rendered).toContain("---\n\n## Fase 1 — Identidade");
		expect(rendered).toContain("### Passos");
		expect(rendered).not.toMatch(/^## Passos$/m);
		expect(rendered).toContain("- **1.1** — Criar tema\n  - Verificação: Abrir /settings");
		expect(rendered).toContain("- **1.2** — Ajustar barra\n  - Verificação: Testar em 80 colunas");
		expect(rendered).not.toContain("| Passo |");

		const wide = transformPlanMarkdown(plan, 120);
		expect(wide).toContain("---\n\n## Fase 1 — Identidade");
		expect(wide).toContain("| Passo | Ação | Verificação |");
		expect(wide).toContain("### Passos");
	});

	it("recognizes English plan headings and resolves saved plan files", () => {
		const english = "# Architecture Plan\n\n## Goal\n\nKeep modules small.\n\n## Phase 1\n\n### Steps\n";
		expect(isPlanMarkdown(english)).toBe(true);
		expect(transformPlanMarkdown(english, 120)).toContain("---\n\n## Phase 1");

		root = mkdtempSync(join(tmpdir(), "ciel-plans-resolve-"));
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		mkdirSync(cwd, { recursive: true });
		expect(formatPlansList([])).toContain("No saved plans");
		expect(() => readPlanFile(cwd)).toThrow(`Not a plan file: ${cwd}`);

		const saved = savePlan(plan, { cwd, agentDir, now: new Date("2026-12-17T12:00:00Z") });
		expect(formatPlansList(listPlans(cwd, agentDir))).toContain(saved.path);
		expect(resolveSavedPlan("organização", cwd, agentDir)?.path).toBe(saved.path);
		expect(resolveSavedPlan("inexistente", cwd, agentDir)).toBeUndefined();
	});
});
