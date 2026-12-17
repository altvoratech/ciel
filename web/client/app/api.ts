// Cliente HTTP do contrato em web/contract/routes.md. Mesma origem, POST em JSON.

import type { Envelope } from "../core/sse.ts";

export type ModelRef = { provider: string; id: string };
export type Mode = "analise" | "plan" | "build";
export type ChatSummary = { chatId: string; cwd: string; title?: string; model?: ModelRef; mode?: Mode; createdAt: string; updatedAt: string };
export type CatalogModel = ModelRef & { name: string };
export type Catalog = { current: ModelRef | null; models: CatalogModel[]; mode?: Mode };
export type ToolSummary = { name: string; description: string; active: boolean; mayRequireApproval: boolean };
export type HistoryRow = { role: "user" | "assistant"; text: string; tools?: string[]; thinking?: string;
  toolErrors?: { name: string; detail: string }[] };
export type History = { chatId: string; persisted: boolean; lost: boolean; rows: HistoryRow[]; sessionId?: string };
export type Decision = "allow" | "deny";

export class HttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const JSON_HEADERS = { "Content-Type": "application/json" };

async function failure(res: Response): Promise<HttpError> {
  const body = await res.json().catch(() => ({}));
  return new HttpError(typeof body?.error === "string" ? body.error : `HTTP ${res.status}`, res.status);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw await failure(res);
  return await res.json() as T;
}

function post<T>(path: string, data: unknown): Promise<T> {
  return request<T>(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(data) });
}

export const api = {
  chats: () => request<{ defaultCwd: string; chats: ChatSummary[] }>("/chats"),
  createChat: (cwd?: string) => post<{ chatId: string }>("/chats", cwd === undefined ? {} : { cwd }),
  history: (chatId: string) => request<History>(`/history?chat=${encodeURIComponent(chatId)}`),
  approve: (chatId: string, id: string, decision: Decision) =>
    post<{ ok: boolean; approved?: boolean }>("/approve", { chatId, id, decision }),
  abort: (chatId: string) => post<{ ok: boolean }>("/abort", { chatId }),
  pending: (chatId: string) => request<{ pending: Envelope<"approval_request">[] }>(`/pending?chat=${encodeURIComponent(chatId)}`),
  models: (chatId: string) => request<Catalog>(`/models?chat=${encodeURIComponent(chatId)}`),
  setModel: (chatId: string, provider: string, modelId: string) => post<{ model: ModelRef }>("/model", { chatId, provider, modelId }),
  setMode: (chatId: string, mode: Mode) => post<{ mode: Mode }>("/mode", { chatId, mode }),
  functions: (chatId: string) => request<{ tools: ToolSummary[] }>(`/functions?chat=${encodeURIComponent(chatId)}`),
  // O snapshot inclui `usage`, que o observador ao vivo não recebe.
  events: (chatId: string) => request<{ events: Envelope[] }>(`/events?chat=${encodeURIComponent(chatId)}&limit=1000`),
  // O status HTTP só informa recusas antes do stream; depois disso, desfechos são eventos.
  async startTurn(chatId: string, text: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch("/chat", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ chatId, text }), signal });
    if (!res.ok) throw await failure(res);
    if (!res.body) throw new Error("Resposta sem corpo");
    return res.body;
  },
};

export const isChatId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);
