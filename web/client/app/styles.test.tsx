import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// As regras de desempenho do visual viram asserções sobre o CSS entregue.
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "styles.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

// Devolve [início, fim) do bloco cujo cabeçalho começa em `at`.
function block(at: number): [number, number] {
  let depth = 0;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return [at, i + 1];
  }
  throw new Error("bloco sem fechamento");
}

function rules(): { selector: string; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));
}

describe("CSS do HUD neon", () => {
  test("sem efeitos caros nem dependências externas", () => {
    // O único @import é o Tailwind, compilado no build para um arquivo estático.
    expect(css.match(/@import[^;]*;/g)).toEqual(['@import "tailwindcss" source("./");']);
    expect(css).not.toMatch(/backdrop-filter|url\(|@font-face|background-attachment:\s*fixed/);
    for (const rule of rules().filter(r => /will-change/.test(r.body))) {
      expect(rule.selector, "will-change só no hover").toMatch(/:hover/);
    }
  });

  test("keyframes só animam opacity e transform", () => {
    for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
      const [start, end] = block(m.index!);
      const props = [...css.slice(start, end).matchAll(/([\w-]+)\s*:/g)].map(p => p[1]);
      expect(props.length, m[1]).toBeGreaterThan(0);
      for (const prop of props) expect(["opacity", "transform"], `${m[1]}: ${prop}`).toContain(prop);
    }
  });

  test("toda animação e todo movimento estão atrás do botão e da preferência do sistema", () => {
    const at = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(at).toBeGreaterThan(-1);
    const [start, end] = block(at);
    const outside = css.slice(0, start) + css.slice(end).replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    expect(outside).not.toMatch(/(^|[;{\s])animation(-name)?\s*:/);
    expect(outside).not.toMatch(/(^|[;{\s])transform\s*:/);
    for (const rule of rules().filter(r => r.selector && /animation\s*:|transform\s*:/.test(r.body))) {
      const index = css.indexOf(rule.body);
      if (index > start && index < end) expect(rule.selector).toMatch(/\[data-motion="on"\]/);
    }
  });

  test("nada pisca mais de três vezes por segundo", () => {
    for (const m of css.matchAll(/animation:\s*[\w-]+\s+([\d.]+)(m?s)/g)) {
      const seconds = Number(m[1]) / (m[2] === "ms" ? 1000 : 1);
      expect(seconds).toBeGreaterThanOrEqual(1 / 3);
    }
  });

  test("componentes não usam animações do Tailwind, que ignorariam o botão Animações", () => {
    const sources = readdirSync(here, { recursive: true, encoding: "utf8" }).filter(f => /\.tsx?$/.test(f) && !f.includes(".test."));
    for (const file of sources) {
      expect(readFileSync(join(here, file), "utf8"), file).not.toMatch(/\b(?:motion-safe:)?animate-[a-z]/);
    }
  });

  test("conteúdo gerado decorativo tem texto alternativo vazio", () => {
    for (const m of css.matchAll(/content:\s*("[^"]+")\s*([^;]*);/g)) {
      expect(m[2], `content ${m[1]}`).toMatch(/^\/\s*""/);
    }
  });
});
