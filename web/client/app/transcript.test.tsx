import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { Transcript } from "./components/Transcript.tsx";
import { Markdown } from "./components/Markdown.tsx";
import { replay } from "./test-utils.ts";
import type { Channel } from "../core/channels.ts";

const show = (id: string, channel: Channel = "author") =>
  render(<Transcript history={[]} view={replay(id, channel)} pending={null} />).container;

describe("replay das fixtures na tela", () => {
  test("01: streaming termina no texto final, com raciocínio recolhível", () => {
    show("01");
    expect(screen.getByText("Uma resposta em vários blocos.")).toBeTruthy();
    expect(screen.getByText("Raciocínio")).toBeTruthy();
    expect(screen.queryByText(/Turno com erro/)).toBeNull();
  });

  test("04: só Negar aparece como recusa do usuário; o turno não vira erro", () => {
    show("04");
    expect(screen.getByText("Negado por você")).toBeTruthy();
    expect(screen.getByText("Fim.")).toBeTruthy();
    expect(screen.queryByText(/falhou|Turno com erro|Cancelado/)).toBeNull();
  });

  test("05: autor desconectado fica sem desfecho; arquivo e observador veem o cancelamento", () => {
    show("05");
    expect(screen.getByText("Conexão encerrada antes do desfecho do turno")).toBeTruthy();
    expect(screen.getByText("Sem decisão registrada nesta conexão")).toBeTruthy();
    expect(screen.queryByText(/Negado/)).toBeNull();
    for (const channel of ["jsonl", "observer"] as const) {
      const { unmount } = render(<Transcript history={[]} view={replay("05", channel)} pending={null} />);
      expect(screen.getByText("Cancelado: a interface desconectou")).toBeTruthy();
      expect(screen.getByText("Turno interrompido")).toBeTruthy();
      unmount();
    }
  });

  test.each([
    ["03", "author", /^Aprovado por você · concluída/],
    ["06", "observer", "Cancelado: o servidor foi encerrado"],
    ["07", "observer", "Bloqueado: nenhuma interface podia aprovar"],
    ["11", "author", "Cancelado: o turno foi interrompido"],
  ] as const)("%s (%s): desfecho próprio %s", (id, channel, label) => {
    show(id, channel);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText("Negado por você")).toBeNull();
  });

  test("08 é erro terminal; 09 recupera após 503 sem mensagem de erro", () => {
    const { unmount } = render(<Transcript history={[]} view={replay("08")} pending={null} />);
    expect(screen.getByText("Turno com erro: 401 Unauthorized")).toBeTruthy();
    unmount();
    show("09");
    expect(screen.getByText("Recuperado.")).toBeTruthy();
    expect(screen.queryByText(/erro/i)).toBeNull();
  });

  test("13: retomada mantém as quatro mensagens na ordem", () => {
    const container = show("13");
    const texts = [...container.querySelectorAll(".msg .plain, .msg .md")].map(el => el.textContent);
    expect(texts).toEqual(["Guarde CIEL-7.", "Anotado.", "Continue.", "Pronto."]);
  });

  test("histórico frio e mensagem pendente aparecem antes do stream", () => {
    render(<Transcript history={[{ role: "user", text: "oi" }, { role: "assistant", text: "**olá**", tools: ["read"] }]}
      view={replay("01", "observer")} pending="segunda" lost />);
    expect(screen.getByText("olá").tagName).toBe("STRONG");
    expect(screen.getByText("Ferramentas: read")).toBeTruthy();
    expect(screen.getByText("segunda")).toBeTruthy();
    expect(screen.getByText(/arquivo desta conversa não foi encontrado/)).toBeTruthy();
  });
});

describe("Markdown seguro", () => {
  test("HTML e destinos perigosos continuam texto; links permitidos isolam a janela", () => {
    const source = "<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](data:text/html,x) [c](https://example.org)";
    const { container } = render(<Markdown text={source} />);
    expect(container.querySelector("script, img, [onerror]")).toBeNull();
    const links = [...container.querySelectorAll("a")];
    expect(links.map(a => a.getAttribute("href"))).toEqual(["https://example.org/"]);
    expect(links[0].rel).toBe("noopener noreferrer");
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });

  test("títulos começam em h2 e blocos de código preservam o conteúdo literal", () => {
    const { container } = render(<Markdown text={"# Título\n\n```html\n<b>x</b>\n```"} />);
    expect(container.querySelector("h2")?.textContent).toBe("Título");
    expect(container.querySelector("pre code")?.textContent).toBe("<b>x</b>");
    expect(container.querySelector("b")).toBeNull();
  });

  test("nenhum módulo do app escreve HTML cru no DOM", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter(f => /\.tsx?$/.test(f) && !f.includes(".test."));
    expect(sources.length).toBeGreaterThan(8);
    for (const file of sources) {
      expect(readFileSync(join(root, file), "utf8"), file).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });
});
