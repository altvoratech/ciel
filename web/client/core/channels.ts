import type { Envelope, Frame } from "./sse.ts";
import { serializePersistedEvent } from "../../contract/persisted-event.mjs";

export type Channel = "author" | "jsonl" | "observer";
export function visibleOn(channel: Channel, type: string): boolean {
  if (channel === "author") return true;
  if (["ready", "text_delta", "thinking_delta"].includes(type)) return false;
  return channel === "jsonl" || !["assistant_text", "usage"].includes(type);
}

// Projeção de entrega das capturas do contrato (não é um serializador de logs).
// O ponto de desconexão vem do transporte, não de uma decisão atribuída ao usuário.
export function projectChannel(frames: readonly Frame[], channel: Channel,
  disconnectAfter?: Pick<Envelope, "turnId" | "seq">): Frame[] {
  const projected: Frame[] = [];
  let connected = false;
  for (const frame of frames) {
    if (frame.kind === "snapshot") {
      if (channel === "observer") projected.push(frame);
    } else if (frame.kind === "ready") {
      connected = true;
      if (channel === "author") projected.push(frame);
    } else {
      const e = frame.data;
      if (visibleOn(channel, e.type) && (channel !== "author" || connected)) {
        projected.push(channel === "jsonl" ? { kind: "event", data: JSON.parse(serializePersistedEvent(e)) } : frame);
      }
      if (e.type === "turn_end" || (e.turnId === disconnectAfter?.turnId && e.seq === disconnectAfter?.seq)) connected = false;
    }
  }
  return projected;
}
