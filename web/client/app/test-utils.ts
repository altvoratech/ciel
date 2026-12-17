import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSseParser } from "../core/sse.ts";
import type { Envelope, Frame } from "../core/sse.ts";
import { projectChannel } from "../core/channels.ts";
import type { Channel } from "../core/channels.ts";
import { finishStream, initialClient, reduceFrame } from "../core/view-model.ts";

// As mesmas gravações do contrato alimentam a tela: sem servidor e sem modelo.
export const CHAT = "00000000-0000-4000-8000-000000000001";
// Caminhos em string: no ambiente happy-dom o `URL` global não é o do Node.
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../contract/fixtures");

export function fixtureText(id: string): string {
  const file = readdirSync(dir).find(name => name.startsWith(`${id}-`));
  if (!file) throw new Error(`Fixture ${id} ausente`);
  return readFileSync(join(dir, file), "utf8");
}

export function fixtureFrames(id: string): Frame[] {
  const parser = createSseParser();
  return [...parser.push(new TextEncoder().encode(fixtureText(id))), ...parser.finish()];
}

// Em 05 a aba fecha ao ver o pedido; a decisão só chega ao arquivo e ao observador.
export function delivered(id: string, channel: Channel): Frame[] {
  const frames = fixtureFrames(id);
  const request = frames.find(f => f.kind === "event" && f.data.type === "approval_request");
  return projectChannel(frames, channel, id === "05" && request ? request.data as Envelope : undefined);
}

export function replay(id: string, channel: Channel = "author") {
  return finishStream(delivered(id, channel).reduce(reduceFrame, initialClient(channel))).view;
}

export function storedEvents(id: string): Envelope[] {
  return delivered(id, "jsonl").flatMap(f => f.kind === "event" ? [f.data] : []);
}
