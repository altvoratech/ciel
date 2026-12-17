import { visibleOn } from "./channels.ts";
import type { Channel } from "./channels.ts";
import type { Envelope, Frame, Ready } from "./sse.ts";

export type Status = "idle" | "streaming" | "awaiting_approval" | "ok" | "error" | "aborted" | "sem_desfecho";
export type Turn = { id: string | null; status: Status; model?: string | null; error?: string };
export type Message = { turnId: string | null; role: "user" | "assistant"; text: string; thinking?: string; final?: boolean };
// `placeholder`: chamada conhecida só pelo pedido de aprovação; o Ciel decide
// a aprovação antes de iniciar a ferramenta, e o `tool_start` a substitui.
export type Tool = { turnId: string | null; id: string; name: string; input?: Record<string, unknown>;
  parentToolCallId?: string; ms?: number; isError?: boolean; detail?: string; approvalId?: string; placeholder?: true };
type Request = Envelope<"approval_request">;
type Decision = Envelope<"approval_decision">;
export type Approval = { id: string; request?: Request; decision?: Decision };

export interface ViewModel {
  chat: string | null;
  ready: Ready | null;
  turn: Turn;
  messages: readonly Message[];
  tools: readonly Tool[];
  approvals: readonly Approval[];
  approval: Request | null; // ação disponível apenas no canal autor
  log: readonly Envelope[];
  systemPrompt: Envelope<"system_prompt"> | null;
  usage: Envelope<"usage"> | null;
  retry: Envelope<"provider_retry"> | null;
  compaction: Envelope<"session_compact"> | null;
}

// Guarda só os eventos do grupo atual para recompor chegadas atrasadas. No
// caminho normal, a inserção no histórico de ordenação é O(1) por delta.
type Entry = { event: Envelope; previous: Entry | null };
export interface ClientState {
  channel: Channel;
  view: ViewModel;
  base: ViewModel;
  tail: Entry | null;
}
export function initialClient(channel: Channel, chat: string | null = null, messages: readonly Message[] = []): ClientState {
  const view: ViewModel = { chat, ready: null, messages, turn: { id: null, status: "idle" }, tools: [],
    approvals: [], approval: null, log: [], systemPrompt: null, usage: null, retry: null, compaction: null };
  return { channel, view, base: view, tail: null };
}

function assistant(messages: readonly Message[], e: Envelope<"text_delta" | "thinking_delta" | "assistant_text">): readonly Message[] {
  const last = messages.at(-1);
  const open = last?.role === "assistant" && last.turnId === e.turnId && !last.final;
  const message: Message = open ? { ...last } : { role: "assistant", text: "", turnId: e.turnId };
  if (e.type === "thinking_delta") message.thinking = (message.thinking ?? "") + e.delta;
  else if (e.type === "text_delta") message.text += e.delta;
  else { message.text = e.text; message.final = true; }
  return open ? messages.with(-1, message) : [...messages, message];
}

function withApproval(v: ViewModel, e: Request | Decision, channel: Channel): ViewModel {
  const index = v.approvals.findIndex(a => a.id === e.id);
  const record = { ...v.approvals[index], id: e.id };
  if (e.type === "approval_request") record.request = e;
  else record.decision = e;
  const approvals = index < 0 ? [...v.approvals, record] : v.approvals.with(index, record);
  const pending = approvals.find(a => a.request?.turnId === v.turn.id && !a.decision)?.request;
  // O contrato não traz toolCallId no pedido. Não inventar a associação
  // quando há duas chamadas simultâneas com o mesmo nome.
  let tools = v.tools;
  const candidates = tools.filter(t => t.turnId === e.turnId && t.name === e.tool && t.isError === undefined && !t.approvalId);
  if ((e.type === "approval_request" || !record.request) && candidates.length === 1) {
    const tool = candidates[0];
    tools = tools.with(tools.indexOf(tool), { ...tool, approvalId: e.id });
  } else if (e.type === "approval_request" && candidates.length === 0) {
    tools = [...tools, { id: e.id, name: e.tool, turnId: e.turnId, input: e.input, approvalId: e.id, placeholder: true }];
  }
  const running = v.turn.status === "streaming" || v.turn.status === "awaiting_approval";
  return { ...v, tools, approvals, approval: channel === "author" ? pending ?? null : null,
    turn: running ? { ...v.turn, status: pending ? "awaiting_approval" : "streaming" } : v.turn };
}

function apply(view: ViewModel, e: Envelope, channel: Channel): ViewModel {
  let v = view.chat === null ? { ...view, chat: e.chat } : view;
  // Um snapshot limitado pode começar no meio do turno.
  if (e.turnId && e.turnId !== v.turn.id) {
    v = { ...v, turn: { id: e.turnId, status: "streaming" }, approval: null, retry: null, usage: null };
  }
  if (visibleOn("observer", e.type)) v = { ...v, log: [...v.log, e] };
  switch (e.type) {
    case "turn_start":
      return { ...v, turn: { id: e.turnId, model: e.model, status: "streaming" },
        messages: [...v.messages, { turnId: e.turnId, role: "user", text: e.prompt }] };
    case "text_delta": case "thinking_delta": case "assistant_text":
      return { ...v, messages: assistant(v.messages, e) };
    case "tool_start": {
      const tool: Tool = { id: e.toolCallId, name: e.name, turnId: e.turnId, input: e.input, parentToolCallId: e.parentToolCallId };
      const placeholder = v.tools.findIndex(t => t.placeholder && t.turnId === e.turnId && t.name === e.name);
      if (placeholder >= 0) return { ...v, tools: v.tools.with(placeholder, { ...tool, approvalId: v.tools[placeholder].approvalId }) };
      // Decisão sem pedido (`no_ui`) também antecede o início da ferramenta.
      const linked = new Set(v.tools.map(t => t.approvalId));
      const waiting = v.approvals.filter(a => !a.request && a.decision?.turnId === e.turnId && a.decision.tool === e.name && !linked.has(a.id));
      return { ...v, tools: [...v.tools, waiting.length === 1 ? { ...tool, approvalId: waiting[0].id } : tool] };
    }
    case "tool_end": {
      const index = v.tools.findIndex(t => t.turnId === e.turnId && t.id === e.toolCallId);
      const tool = { ...v.tools[index], id: e.toolCallId, name: e.name, turnId: e.turnId, ms: e.ms, isError: e.isError, detail: e.detail };
      return { ...v, tools: index < 0 ? [...v.tools, tool] : v.tools.with(index, tool) };
    }
    case "approval_request": case "approval_decision": return withApproval(v, e, channel);
    case "turn_error": return { ...v, turn: { ...v.turn, error: e.error } };
    case "turn_end": return { ...v, turn: { ...v.turn, status: e.outcome }, approval: null };
    case "provider_retry": return { ...v, retry: e };
    case "usage": return { ...v, usage: e };
    case "system_prompt": return { ...v, systemPrompt: e };
    case "session_compact": return { ...v, compaction: e };
    case "provider_error": return v;
  }
}

function addEvent(state: ClientState, event: Envelope): ClientState {
  if (state.view.chat !== null && event.chat !== state.view.chat) return state;
  const previous = state.tail;
  if (!previous || previous.event.turnId !== event.turnId) {
    // Não reabrir um turno antigo ao receber o replay atrasado de outra conexão.
    if (event.turnId && state.view.log.some(e => e.turnId === event.turnId)) return state;
    return { ...state, base: state.view, tail: { event, previous: null }, view: apply(state.view, event, state.channel) };
  }
  if (event.seq > previous.event.seq) {
    return { ...state, tail: { event, previous }, view: apply(state.view, event, state.channel) };
  }
  const events: Envelope[] = [];
  for (let entry: Entry | null = previous; entry; entry = entry.previous) {
    if (entry.event.seq === event.seq) return state;
    events.push(entry.event);
  }
  events.push(event);
  events.sort((a, b) => a.seq - b.seq);
  let rebuilt = { ...state, view: state.base, tail: null } as ClientState;
  for (const e of events) rebuilt = addEvent(rebuilt, e);
  return rebuilt;
}

export function reduceFrame(state: ClientState, frame: Frame): ClientState {
  if (frame.kind === "event") return addEvent(state, frame.data);
  if (frame.kind === "snapshot") {
    let next = initialClient(state.channel, state.view.chat);
    for (const e of frame.data) next = addEvent(next, e);
    return next;
  }
  if (state.view.chat && state.view.chat !== frame.data.chatId) return state;
  const view: ViewModel = { ...state.view, chat: frame.data.chatId, ready: frame.data,
    turn: { id: null, status: "streaming" }, approval: null, retry: null, usage: null };
  return { ...state, view, base: view, tail: null };
}

export function finishStream(state: ClientState): ClientState {
  const { view } = state;
  if (view.turn.status !== "streaming" && view.turn.status !== "awaiting_approval") return state;
  return { ...state, view: { ...view, approval: null, turn: { ...view.turn, status: "sem_desfecho" } } };
}
