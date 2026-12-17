import { isContractEvent, knownEvents } from "../../contract/event-shape.mjs";

type Fields = Record<string, unknown>;
type Payloads = {
  turn_start: { prompt: string; model?: string | null };
  turn_end: { outcome: "ok" | "aborted" | "error"; ms: number };
  turn_error: { error: string };
  system_prompt: { bytes: number; preview: string };
  text_delta: { delta: string };
  thinking_delta: { delta: string };
  assistant_text: { text: string; model?: string; stopReason: string };
  tool_start: { name: string; toolCallId: string; input: Fields; parentToolCallId?: string };
  tool_end: { name: string; toolCallId: string; isError: boolean; detail?: string; ms?: number; parentToolCallId?: string };
  approval_request: { id: string; tool: string; chatId: string; input: Fields };
  approval_decision: { id: string; tool: string; approved: boolean; outcome: "allow" | "deny" | "cancel" | "no_ui";
    by: "user" | "none" | "shutdown" | "abort" | "disconnect"; reason?: string; waitedMs: number };
  provider_error: { status: number };
  provider_retry: { phase: "start"; attempt: number; maxAttempts: number; delayMs: number; error?: string }
    | { phase: "end"; attempt: number; success: boolean; error?: string };
  session_compact: { phase: "end" | "failed"; reason: string; aborted: boolean; error?: string };
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; costTotal: number };
};
export type Envelope<K extends keyof Payloads = keyof Payloads> = {
  [T in K]: Readonly<{ ts: string; chat: string; turnId: string | null; seq: number; type: T } & Payloads[T]>
}[K];
export type Ready = { chatId: string; sessionId: string; resumed: boolean; lost: boolean };
export type Frame = { kind: "ready"; data: Ready } | { kind: "event"; data: Envelope }
  | { kind: "snapshot"; data: readonly Envelope[] };

function envelope(value: unknown): Envelope | undefined {
  if (!value || typeof value !== "object" || !("type" in value)) throw new Error("Envelope SSE inválido");
  if (!knownEvents.has(value.type as string)) return;
  if (!isContractEvent(value)) throw new Error(`Payload SSE inválido: ${value.type}`);
  return value as Envelope;
}

// Também aceita o par event.type / event.data entregue pelo EventSource.
export function decodeFrame(name: string, json: string): Frame | undefined {
  if (name !== "ready" && name !== "message" && !knownEvents.has(name)) return;
  const data = JSON.parse(json);
  if (name === "ready") {
    if (typeof data?.chatId !== "string" || typeof data.sessionId !== "string"
      || typeof data.resumed !== "boolean" || typeof data.lost !== "boolean") throw new Error("ready inválido");
    return { kind: "ready", data };
  }
  if (name === "message" && Array.isArray(data?.snapshot)) {
    return { kind: "snapshot", data: data.snapshot.map(envelope).filter((e: Envelope | undefined) => e !== undefined) };
  }
  if (name !== "message" && name !== data?.type) throw new Error("Nome SSE diverge do envelope");
  const event = envelope(data);
  if (event) return { kind: "event", data: event };
}

// Uma instância por resposta. EOF descarta o último frame se não foi delimitado.
export function createSseParser() {
  const decoder = new TextDecoder();
  let line = "", name = "", fields: string[] = [];
  let afterCR = false;
  function consume(text: string): Frame[] {
    const frames: Frame[] = [];
    for (const char of text) {
      if (char === "\n" && afterCR) { afterCR = false; continue; }
      afterCR = char === "\r";
      if (!afterCR && char !== "\n") { line += char; continue; }
      if (line === "") {
        if (fields.length) {
          const frame = decodeFrame(name || "message", fields.join("\n"));
          if (frame) frames.push(frame);
        }
        fields = [];
        name = "";
      } else {
        const colon = line.indexOf(":");
        const key = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (key === "data") fields.push(value);
        if (key === "event") name = value;
      }
      line = "";
    }
    return frames;
  }
  return {
    push: (bytes: Uint8Array) => consume(decoder.decode(bytes, { stream: true })),
    finish() {
      const frames = consume(decoder.decode());
      line = name = ""; fields = []; afterCR = false;
      return frames;
    },
  };
}
