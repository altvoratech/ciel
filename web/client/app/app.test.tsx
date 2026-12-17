import { beforeEach, describe, expect, test, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import axe from "axe-core";
import { App } from "./App.tsx";
import { CHAT, fixtureText, storedEvents } from "./test-utils.ts";

type Reply = { status?: number; json?: unknown; body?: ReadableStream<Uint8Array> };
type Call = { method: string; path: string; body: unknown };

// Servidor falso no nível de fetch: mesmas rotas e formatos de web/contract/routes.md.
const CATALOG = { current: { provider: "faux", id: "faux-1" }, models: [
  { provider: "faux", id: "faux-1", name: "Faux Model" }, { provider: "faux", id: "faux-2", name: "Faux Dois" },
  { provider: "outro", id: "x/y:z", name: "Outro" }] };

function fakeServer(custom: Record<string, (call: Call) => Reply | Promise<Reply>>) {
  const routes: Record<string, (call: Call) => Reply | Promise<Reply>> = {
    "GET /pending": () => ({ json: { pending: [] } }),
    "GET /models": () => ({ json: CATALOG }),
    ...custom,
  };
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://127.0.0.1");
    const call = { method: init.method ?? "GET", path: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const route = routes[`${call.method} ${url.pathname}`];
    if (!route) throw new Error(`rota não simulada: ${call.method} ${call.path}`);
    const reply = await route(call);
    const status = reply.status ?? 200;
    return { ok: status < 400, status, body: reply.body ?? null, json: async () => reply.json ?? {} } as unknown as Response;
  }));
  return calls;
}

function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const encoder = new TextEncoder();
  return { body, push: (text: string) => controller.enqueue(encoder.encode(text)), close: () => controller.close() };
}

const summary = { chatId: CHAT, cwd: "/home/projeto", title: "Teste", createdAt: "2000-01-01T00:00:00.000Z", updatedAt: "2000-01-01T00:00:00.000Z" };
const emptyHistory = { json: { chatId: CHAT, persisted: false, lost: false, rows: [] } };

class FakeEventSource {
  static last: FakeEventSource | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeEventSource.last = this; }
  close() { this.readyState = 2; }
  emit(data: unknown) { act(() => this.onmessage?.({ data: JSON.stringify(data) })); }
}

beforeEach(() => {
  FakeEventSource.last = null;
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("App com servidor simulado", () => {
  test("modo da conversa: lista opções, troca por POST /mode e trava durante o turno", async () => {
    const stream = controlledStream();
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [{ ...summary, mode: "plan" }] } }),
      "GET /history": () => emptyHistory,
      "POST /mode": () => ({ json: { mode: "analise" } }),
      "POST /chat": () => ({ body: stream.body }),
    });
    render(<App />);
    const select = screen.getByRole("combobox", { name: "Modo" }) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("plan"));
    expect([...select.options].map(o => o.text)).toEqual(["Análise", "Planejamento", "Implementação"]);
    await userEvent.selectOptions(select, "analise");
    expect(calls.find(c => c.path === "/mode")?.body).toEqual({ chatId: CHAT, mode: "analise" });
    expect(select.value).toBe("analise");
    await userEvent.type(screen.getByRole("textbox", { name: "Mensagem" }), "x{Enter}");
    await waitFor(() => expect(select.disabled).toBe(true));
    act(() => { stream.push(fixtureText("01")); stream.close(); });
    await waitFor(() => expect(select.disabled).toBe(false));
  });

  test("histórico traduz somente o erro exato de ferramenta indisponível", async () => {
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => ({ json: { chatId: CHAT, persisted: true, rows: [{ role: "assistant", text: "", tools: ["write"],
        toolErrors: [{ name: "write", detail: "Tool write not found" }, { name: "write", detail: "Tool write not found: outro erro" }] }] } }),
    });
    render(<App />);
    expect(await screen.findByText(/write não está disponível no modo atual/)).toBeTruthy();
    expect(screen.getByText(/Tool write not found: outro erro/)).toBeTruthy();
  });

  test("turno com aprovação: Negar envia POST /approve com o id do pedido", async () => {
    const user = userEvent.setup();
    const stream = controlledStream();
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/home/projeto", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /chat": () => ({ body: stream.body }),
      "POST /approve": () => ({ json: { ok: true, approved: false } }),
    });
    render(<App />);
    await screen.findByRole("option", { name: "Teste" });
    expect(screen.getByText("/home/projeto")).toBeTruthy();

    await user.type(screen.getByRole("textbox", { name: "Mensagem" }), "Escreva o arquivo.{Enter}");
    await waitFor(() => expect(calls.some(c => c.path === "/chat")).toBe(true));
    expect(calls.find(c => c.path === "/chat")!.body).toEqual({ chatId: CHAT, text: "Escreva o arquivo." });
    expect(screen.getByRole("button", { name: "Parar" })).toBeTruthy();

    const raw = fixtureText("04");
    const cut = raw.indexOf("event: approval_decision");
    act(() => stream.push(raw.slice(0, cut)));
    const dialog = await screen.findByRole("dialog", { name: "Permitir write?" });
    expect((dialog as HTMLDialogElement).open).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Aguardando sua aprovação");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Negar" }));

    await user.click(within(dialog).getByRole("button", { name: "Negar" }));
    expect(calls.find(c => c.path === "/approve")!.body).toEqual({ chatId: CHAT, id: "00000000-0000-4000-8000-000000000004", decision: "deny" });

    act(() => { stream.push(raw.slice(cut)); stream.close(); });
    await screen.findByText("Fim.");
    expect(screen.getByText("Negado por você")).toBeTruthy();
    expect((dialog as HTMLDialogElement).open).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Turno concluído");
    expect(screen.getByRole("button", { name: "Enviar" })).toBeTruthy();
  });

  test("stream que termina no meio da aprovação fica sem desfecho e fecha o diálogo", async () => {
    const user = userEvent.setup();
    const stream = controlledStream();
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /chat": () => ({ body: stream.body }),
    });
    render(<App />);
    await screen.findByRole("option", { name: "Teste" });
    await user.type(screen.getByRole("textbox", { name: "Mensagem" }), "x{Enter}");
    const raw = fixtureText("05");
    act(() => { stream.push(raw.slice(0, raw.indexOf("event: approval_decision"))); stream.close(); });
    await screen.findByText("Sem decisão registrada nesta conexão");
    expect(screen.getByRole("status").textContent).toBe("Conexão encerrada antes do desfecho do turno");
    expect(document.querySelector<HTMLDialogElement>("dialog.approval")!.open).toBe(false);
    expect(calls.some(c => c.path === "/approve")).toBe(false);
  });

  test("409 vira alerta e devolve o texto ao composer", async () => {
    const user = userEvent.setup();
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /chat": () => ({ status: 409, json: { error: "Turno em andamento neste chat" } }),
    });
    render(<App />);
    await screen.findByRole("option", { name: "Teste" });
    const box = screen.getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
    await user.type(box, "de novo{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("Turno em andamento neste chat");
    await waitFor(() => expect(box.value).toBe("de novo"));
  });

  test("sem conversa, a primeira mensagem cria o chat na pasta padrão e então envia", async () => {
    const user = userEvent.setup();
    let created = false;
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: created ? [summary] : [] } }),
      "POST /chats": () => { created = true; return { json: { chatId: CHAT } }; },
      "GET /history": () => emptyHistory,
      "POST /chat": () => {
        const stream = controlledStream();
        stream.push(fixtureText("01"));
        stream.close();
        return { body: stream.body };
      },
    });
    render(<App />);
    await screen.findByRole("option", { name: "Nenhuma conversa salva" });
    await user.type(screen.getByRole("textbox", { name: "Mensagem" }), "Olá!{Enter}");
    await screen.findByText("Uma resposta em vários blocos.");
    expect(calls.find(c => c.method === "POST" && c.path === "/chats")!.body).toEqual({});
    expect(calls.find(c => c.path === "/chat")!.body).toEqual({ chatId: CHAT, text: "Olá!" });
  });

  test("Parar pede POST /abort ao servidor", async () => {
    const user = userEvent.setup();
    const stream = controlledStream();
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /chat": () => ({ body: stream.body }),
      "POST /abort": () => { stream.push(fixtureText("11")); stream.close(); return { json: { ok: true } }; },
    });
    render(<App />);
    await screen.findByRole("option", { name: "Teste" });
    await user.type(screen.getByRole("textbox", { name: "Mensagem" }), "x{Enter}");
    await user.click(await screen.findByRole("button", { name: "Parar" }));
    expect(calls.find(c => c.path === "/abort")!.body).toEqual({ chatId: CHAT });
    await screen.findByText("Cancelado: o turno foi interrompido");
    expect(screen.getByRole("status").textContent).toBe("Turno interrompido");
  });
});

describe("animações", () => {
  test("desligadas por padrão; o botão alterna e lembra a escolha", async () => {
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
    });
    render(<App />);
    const button = await screen.findByRole("button", { name: "Animações" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(document.documentElement.dataset.motion).toBe("off");
    await userEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.motion).toBe("on");
    expect(localStorage.getItem("ciel.motion")).toBe("1");
  });
});

describe("painel de execução", () => {
  test("snapshot substitui, eventos ao vivo acumulam, filtro e turno curto com id completo", async () => {
    localStorage.setItem("ciel.log", "1");
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
    });
    render(<App />);
    await waitFor(() => expect(FakeEventSource.last?.url).toBe(`/events?chat=${CHAT}&live=1`));
    const panel = screen.getByRole("complementary", { name: "Execução" });
    const events = storedEvents("05");
    FakeEventSource.last!.emit({ snapshot: events });
    FakeEventSource.last!.emit({ snapshot: events }); // reconexão não duplica
    expect(within(panel).getAllByText("write: Cancelado: a interface desconectou")).toHaveLength(1);
    const tag = within(panel).getAllByText("t1")[0];
    expect(tag.getAttribute("title")).toBe("000000000003-t1");
    expect(within(panel).getByText("ao vivo")).toBeTruthy();

    await userEvent.selectOptions(within(panel).getByRole("combobox", { name: "Filtrar eventos" }), "approvals");
    expect(within(panel).getAllByRole("listitem").map(li => li.querySelector(".txt")!.textContent))
      .toEqual(["Aprovação pendente: write", "write: Cancelado: a interface desconectou"]);

    await userEvent.click(screen.getByRole("button", { name: "Execução" }));
    expect(panel.hidden).toBe(true);
    // O observador segue ligado para revelar aprovações pedidas por outra aba.
    expect(FakeEventSource.last!.readyState).not.toBe(2);
  });

  test("Métricas somam o JSONL e Funções lista as ferramentas da sessão", async () => {
    localStorage.setItem("ciel.log", "1");
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "GET /events": () => ({ json: { events: [...storedEvents("04"), ...storedEvents("09")] } }),
      "GET /functions": () => ({ json: { tools: [
        { name: "read", description: "Read file contents\nmais detalhes", active: true, mayRequireApproval: false },
        { name: "write", description: "Create or overwrite files", active: true, mayRequireApproval: true },
      ] } }),
    });
    render(<App />);
    const panel = await screen.findByRole("complementary", { name: "Execução" });
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    FakeEventSource.last!.emit({ snapshot: storedEvents("04") });

    await userEvent.click(within(panel).getByRole("button", { name: "Métricas" }));
    const metrics = await within(panel).findByLabelText("Métricas");
    const stat = (label: string) => within(metrics).getAllByText(label)[0].nextElementSibling!.textContent;
    expect(calls.some(c => c.path === `/events?chat=${CHAT}&limit=1000`)).toBe(true);
    expect(stat("Negadas por você")).toBe("1");
    expect(stat("Novas tentativas")).toBe("1");
    expect(stat("Respostas HTTP ≥ 400")).toBe("1");
    expect(within(metrics).getByText(/write ×1/)).toBeTruthy();

    await userEvent.click(within(panel).getByRole("button", { name: "Funções" }));
    const functions = await within(panel).findByLabelText("Funções");
    await within(functions).findByText("Read file contents");
    expect(within(functions).getAllByText("pode exigir aprovação")).toHaveLength(1);
    expect(within(functions).getByText("Negado por você")).toBeTruthy();
    expect(within(functions).getByText(/"path": "saida.txt"/)).toBeTruthy();
    expect(localStorage.getItem("ciel.panel")).toBe("functions");
  });
});

describe("seletor de modelo", () => {
  test("lista por provedor, troca com POST /model e trava durante o turno", async () => {
    const user = userEvent.setup();
    const stream = controlledStream();
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /model": call => ({ json: { model: { provider: (call.body as any).provider, id: (call.body as any).modelId } } }),
      "POST /chat": () => ({ body: stream.body }),
    });
    render(<App />);
    const select = await screen.findByRole("combobox", { name: "Modelo" }) as HTMLSelectElement;
    await waitFor(() => expect(select.selectedOptions[0]?.textContent).toBe("Faux Model"));
    expect([...select.querySelectorAll("optgroup")].map(g => g.label)).toEqual(["faux", "outro"]);
    await user.selectOptions(select, "Outro");
    expect(calls.find(c => c.path === "/model")!.body).toEqual({ chatId: CHAT, provider: "outro", modelId: "x/y:z" });
    await waitFor(() => expect(select.selectedOptions[0].textContent).toBe("Outro"));
    await user.type(screen.getByRole("textbox", { name: "Mensagem" }), "x{Enter}");
    await waitFor(() => expect(select.disabled).toBe(true));
    act(() => { stream.push(fixtureText("01")); stream.close(); });
    await waitFor(() => expect(select.disabled).toBe(false));
  });

  test("recusa do servidor vira alerta e mantém a seleção anterior", async () => {
    const user = userEvent.setup();
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "POST /model": () => ({ status: 404, json: { error: "Modelo indisponível (sem credencial ou inexistente)" } }),
    });
    render(<App />);
    const select = await screen.findByRole("combobox", { name: "Modelo" }) as HTMLSelectElement;
    await waitFor(() => expect(select.selectedOptions[0]?.textContent).toBe("Faux Model"));
    await user.selectOptions(select, "Faux Dois");
    expect((await screen.findByRole("alert")).textContent).toContain("Modelo indisponível");
    expect(select.selectedOptions[0].textContent).toBe("Faux Model");
  });
});

describe("aprovação pedida em outra aba", () => {
  test("o diálogo aparece pela consulta de pendentes e some depois da decisão", async () => {
    const user = userEvent.setup();
    const frames = storedEvents("04");
    const request = frames.find(e => e.type === "approval_request")!;
    let pending = [request];
    const calls = fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "GET /pending": () => ({ json: { pending } }),
      "POST /approve": () => { pending = []; return { json: { ok: true, approved: false } }; },
    });
    render(<App />);
    const dialog = await screen.findByRole("dialog", { name: "Permitir write?" }) as HTMLDialogElement;
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Negar" }));
    await user.click(within(dialog).getByRole("button", { name: "Negar" }));
    expect(calls.find(c => c.path === "/approve")!.body).toEqual({ chatId: CHAT, id: request.id, decision: "deny" });
    await waitFor(() => expect(dialog.open).toBe(false));
  });

  test("decisão vista pelo observador fecha o diálogo mesmo antes de nova consulta", async () => {
    const frames = storedEvents("04");
    const request = frames.find(e => e.type === "approval_request")!;
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
      "GET /pending": () => ({ json: { pending: [request] } }),
    });
    render(<App />);
    const dialog = await screen.findByRole("dialog", { name: "Permitir write?" }) as HTMLDialogElement;
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    FakeEventSource.last!.emit({ snapshot: frames });
    await waitFor(() => expect(dialog.open).toBe(false));
  });
});

describe("acessibilidade (axe-core)", () => {
  const options = { rules: { "color-contrast": { enabled: false } } } as const;

  test("tela principal com histórico, painel aberto e diálogo de aprovação", async () => {
    localStorage.setItem("ciel.log", "1");
    const stream = controlledStream();
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => ({ json: { chatId: CHAT, persisted: true, lost: false,
        rows: [{ role: "user", text: "oi" }, { role: "assistant", text: "# Título\n\n- item\n\n```js\nx\n```", tools: ["read"] }] } }),
      "POST /chat": () => ({ body: stream.body }),
    });
    render(<App />);
    await screen.findByText("Título");
    await waitFor(() => expect(FakeEventSource.last).not.toBeNull());
    FakeEventSource.last!.emit({ snapshot: storedEvents("04") });
    expect((await axe.run(document.body, options)).violations.map(v => v.id)).toEqual([]);

    await userEvent.type(screen.getByRole("textbox", { name: "Mensagem" }), "x{Enter}");
    const raw = fixtureText("04");
    act(() => stream.push(raw.slice(0, raw.indexOf("event: approval_decision"))));
    await screen.findByRole("dialog", { name: "Permitir write?" });
    expect((await axe.run(document.body, options)).violations.map(v => v.id)).toEqual([]);
  });

  test("diálogo de nova conversa", async () => {
    fakeServer({
      "GET /chats": () => ({ json: { defaultCwd: "/p", chats: [summary] } }),
      "GET /history": () => emptyHistory,
    });
    render(<App />);
    await screen.findByRole("option", { name: "Teste" });
    await userEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    await screen.findByRole("dialog", { name: "Nova conversa" });
    expect((await axe.run(document.body, options)).violations.map(v => v.id)).toEqual([]);
  });
});
