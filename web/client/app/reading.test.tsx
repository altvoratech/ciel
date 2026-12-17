import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CollapsibleCode, CopyButton, ThinkingBlock } from "./components/primitives.tsx";
import { nearEnd } from "./useTranscriptScroll.ts";

describe("controles de leitura", () => {
  test("até 12 linhas abre sem botão de recolher; 13 com prévia; a escolha manual persiste durante os deltas", () => {
    const lines = Array.from({ length: 14 }, (_, i) => `linha ${i + 1}`);
    const block = (count: number) => <CollapsibleCode text={lines.slice(0, count).join("\n")} language="js" />;
    const { rerender } = render(block(12));
    expect(screen.queryByRole("button", { name: /Recolher|Expandir/ })).toBeNull();
    expect(screen.getByLabelText("Código js").textContent).toBe(lines.slice(0, 12).join("\n"));
    rerender(block(13));
    expect(screen.getByLabelText("Prévia das primeiras 8 linhas").textContent).toBe(lines.slice(0, 8).join("\n"));
    fireEvent.click(screen.getByRole("button", { name: /Expandir js/ }));
    rerender(block(14));
    expect(screen.getByLabelText("Código js").textContent).toBe(lines.join("\n"));
  });

  test("falha do clipboard é visível e permite tentar de novo", async () => {
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("sem permissão")).mockResolvedValue(undefined);
    render(<CopyButton text="**literal**" label="Copiar resposta" />);
    fireEvent.click(screen.getByRole("button", { name: "Copiar resposta" }));
    fireEvent.click(await screen.findByRole("button", { name: "Falhou ao copiar" }));
    expect(await screen.findByRole("button", { name: "Copiado" })).toBeTruthy();
    expect(copy).toHaveBeenLastCalledWith("**literal**");
  });

  test("pensamento começa fechado e conta linhas", () => {
    const { container } = render(<ThinkingBlock text={"uma\nduas"} />);
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.querySelector("summary")?.textContent).toBe("Raciocínio · 2 linhas");
  });

  test("o limiar inclusivo de acompanhamento é 48 px", () => {
    expect(nearEnd({ scrollHeight: 900, clientHeight: 600, scrollTop: 252 })).toBe(true);
    expect(nearEnd({ scrollHeight: 900, clientHeight: 600, scrollTop: 251 })).toBe(false);
  });
});
