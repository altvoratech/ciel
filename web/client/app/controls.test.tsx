import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { ApprovalDialog } from "./components/ApprovalDialog.tsx";
import { Composer } from "./components/Composer.tsx";
import { ProjectDialog } from "./components/ProjectDialog.tsx";
import { delivered } from "./test-utils.ts";
import { initialClient, reduceFrame } from "../core/view-model.ts";

function pendingRequest() {
  const frames = delivered("04", "author");
  const upTo = frames.findIndex(f => f.kind === "event" && f.data.type === "approval_request");
  const view = frames.slice(0, upTo + 1).reduce(reduceFrame, initialClient("author")).view;
  if (!view.approval) throw new Error("fixture sem aprovação pendente");
  return view.approval;
}

describe("ApprovalDialog", () => {
  test("abre modal com foco em Negar; Esc não decide e não fecha", async () => {
    const onDecide = vi.fn(async () => {});
    const request = pendingRequest();
    render(<ApprovalDialog request={request} onDecide={onDecide} />);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute("closedby")).toBe("none");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Negar" }));
    const cancel = new Event("cancel", { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(dialog.open).toBe(true);
    expect(onDecide).not.toHaveBeenCalled();
  });

  test("Enter no foco inicial nega; Tab leva a Permitir uma vez; cada botão envia a sua decisão", async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn(async () => {});
    const request = pendingRequest();
    render(<ApprovalDialog request={request} onDecide={onDecide} />);
    await user.keyboard("{Enter}");
    expect(onDecide).toHaveBeenLastCalledWith(request.id, "deny");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Permitir uma vez" }));
    await user.click(screen.getByRole("button", { name: "Permitir uma vez" }));
    expect(onDecide).toHaveBeenLastCalledWith(request.id, "allow");
  });

  test("argumentos da ferramenta são texto, e o diálogo fecha quando a decisão chega", () => {
    const request = { ...pendingRequest(), input: { content: "<img src=x onerror=alert(1)>" } };
    const { rerender } = render(<ApprovalDialog request={request} onDecide={async () => {}} />);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.textContent).toContain("<img src=x onerror=alert(1)>");
    rerender(<ApprovalDialog request={null} onDecide={async () => {}} />);
    expect(dialog.open).toBe(false);
  });
});

describe("Composer", () => {
  test("Enter envia; Shift+Enter e Enter de composição IME não enviam", () => {
    const onSend = vi.fn(async () => true);
    render(<Composer busy={false} onSend={onSend} onStop={() => {}} />);
    const box = screen.getByRole("textbox", { name: "Mensagem" });
    fireEvent.change(box, { target: { value: "olá" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("olá");
  });

  test("recusa antes do stream devolve o texto; ocupado mostra Parar", async () => {
    const onStop = vi.fn();
    const { rerender } = render(<Composer busy={false} onSend={async () => false} onStop={onStop} />);
    const box = screen.getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
    await userEvent.type(box, "repita{Enter}");
    await waitFor(() => expect(box.value).toBe("repita"));
    rerender(<Composer busy onSend={async () => true} onStop={onStop} />);
    await userEvent.click(screen.getByRole("button", { name: "Parar" }));
    expect(onStop).toHaveBeenCalled();
  });
});

describe("ProjectDialog", () => {
  test("erro do servidor fica no campo com aria-invalid; sucesso fecha", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreate = vi.fn()
      .mockRejectedValueOnce(new Error("A pasta do projeto não existe ou não está acessível."))
      .mockResolvedValueOnce(undefined);
    render(<ProjectDialog open defaultCwd="/home/projeto" recent={["/home/outro"]} onCreate={onCreate} onClose={onClose} />);
    const field = screen.getByLabelText("Pasta do projeto (caminho absoluto)") as HTMLInputElement;
    expect(field.value).toBe("/home/projeto");
    await user.clear(field);
    await user.type(field, "/nao/existe");
    await user.click(screen.getByRole("button", { name: "Criar conversa" }));
    await screen.findByText("A pasta do projeto não existe ou não está acessível.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toContain("project-error");
    expect(onCreate).toHaveBeenLastCalledWith("/nao/existe");
    await user.click(screen.getByRole("button", { name: "Criar conversa" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
