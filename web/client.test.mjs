import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { createSseParser, decodeFrame } from "./client/core/sse.ts";
import { projectChannel, visibleOn } from "./client/core/channels.ts";
import { initialClient, reduceFrame, finishStream } from "./client/core/view-model.ts";

const fixtures = new URL("./contract/fixtures/", import.meta.url);
const files = (await readdir(fixtures)).filter(f => f.endsWith(".sse")).sort();
assert.equal(files.length, 17);
const channels = ["author", "jsonl", "observer"];
const captures = new Map();
for (const file of files) {
  const parser = createSseParser();
  const bytes = await readFile(new URL(file, fixtures));
  captures.set(file.slice(0, 2), [...parser.push(bytes), ...parser.finish()]);
}

function delivery(id, channel) {
  const capture = captures.get(id);
  // Na ação roteirizada de 05 a interface fecha ao ver o pedido, não ao
  // receber a decisão (essa decisão só o observador/arquivo vê).
  const cutoff = id === "05" ? capture.find(f => f.data.type === "approval_request").data : undefined;
  return projectChannel(capture, channel, cutoff);
}
function result(id, channel = "author") {
  return finishStream(delivery(id, channel).reduce(reduceFrame, initialClient(channel))).view;
}

for (const file of files) {
  test(`cliente: replay de ${file} nos três canais`, t => {
    for (const channel of channels) {
      t.assert.snapshot(result(file.slice(0, 2), channel), {
        // Uma linha por campo do estado: mesmo conteúdo, sem milhares de linhas de indentação.
        serializers: [view => Object.entries(view).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")],
      });
    }
  });
}

test("cliente: projeções obedecem à tabela do contrato", async () => {
  const doc = await readFile(new URL("./contract/routes.md", import.meta.url), "utf8");
  const table = doc.split("| Evento | Autor conectado |")[1].split("\n\n")[0];
  const types = new Set(["ready", ...[...captures.values()].flat().map(f => f.data.type).filter(Boolean)]);
  const seen = new Set();
  for (const row of table.split("\n").slice(2)) {
    const [label, ...cells] = row.split("|").slice(1, -1);
    const names = label.includes("Demais") ? [...types].filter(type => !seen.has(type)) : [...label.matchAll(/`([^`]+)`/g)].map(m => m[1]);
    for (const type of names) {
      assert.deepEqual(channels.map(c => visibleOn(c, type)), cells.map(c => c.trim().startsWith("sim")), type);
      seen.add(type);
    }
  }
  assert.deepEqual(seen, types);
});

test("cliente: EOF não decide aprovação, nem inventa desfecho; aprovação só no autor", () => {
  const frames = delivery("05", "author");
  const live = frames.reduce(reduceFrame, initialClient("author"));
  assert.equal(live.view.approval.tool, "write");
  assert.equal(live.view.turn.status, "awaiting_approval");
  const { view } = finishStream(live);
  assert.equal(view.turn.status, "sem_desfecho");
  assert.equal(view.approval, null);
  assert.equal(view.approvals[0].decision, undefined);
  for (const [id, outcome, by] of [
    ["03", "allow", "user"], ["04", "deny", "user"], ["05", "cancel", "disconnect"],
    ["06", "cancel", "shutdown"], ["07", "no_ui", "none"], ["11", "cancel", "abort"],
  ]) {
    const observer = result(id, "observer");
    const decision = observer.approvals[0].decision;
    assert.deepEqual([decision.outcome, decision.by], [outcome, by]);
    assert.equal(observer.tools[0].approvalId, decision.id);
  }
  assert.equal(result("07").turn.status, "idle", "nenhum POST do autor");
  assert.deepEqual(frames.reduce(reduceFrame, initialClient("observer")).view.approval, null);
  assert.equal(result("05", "jsonl").turn.status, "aborted");
  assert.equal(result("04").tools[0].isError, true);
  assert.equal(result("04").turn.status, "ok");
  assert.equal(result("08").turn.status, "error");
});

test("cliente: ready sem turn_start é um prefixo; o histórico carregado é preservado", () => {
  const messages = [{ role: "assistant", turnId: null, text: "Histórico" }];
  const [ready] = delivery("01", "author");
  const { view } = finishStream(reduceFrame(initialClient("author", ready.data.chatId, messages), ready));
  assert.equal(view.turn.status, "sem_desfecho");
  assert.deepEqual(view.messages, messages);
});

test("cliente: a projeção persistida limita e oculta strings sem alterar o objeto ao vivo", () => {
  const frame = delivery("04", "author").find(f => f.data.type === "approval_request");
  const input = { password: "exemplo", content: "á".repeat(2000) };
  const live = { ...frame, data: { ...frame.data, input } };
  const [stored] = projectChannel([live], "jsonl");
  assert.equal(stored.data.input.password, "[oculto]");
  assert.match(stored.data.input.content, /4000 bytes no original/);
  assert.deepEqual(projectChannel([live], "observer")[0].data.input, input);
  assert.equal(input.content.length, 2000);
});

test("cliente: retry intermediário, seq com lacunas, duplicatas e deltas atrasados", () => {
  const retry = delivery("09", "author");
  const until503 = retry.slice(0, retry.findIndex(f => f.data.type === "provider_error") + 1);
  assert.equal(until503.reduce(reduceFrame, initialClient("author")).view.turn.status, "streaming");
  assert.equal(result("09").turn.status, "ok");

  const frames = delivery("01", "author");
  const i = frames.findIndex(f => f.data.type === "text_delta");
  const prefix = frames.slice(0, i).reduce(reduceFrame, initialClient("author"));
  const previous = JSON.stringify(prefix);
  const inOrder = [frames[i], frames[i + 1]].reduce(reduceFrame, prefix);
  const reordered = [frames[i + 1], frames[i], frames[i]].reduce(reduceFrame, prefix);
  assert.deepEqual(reordered.view, inOrder.view);
  assert.equal(JSON.stringify(prefix), previous, "o reducer não altera o estado anterior");
  assert.equal(result("01").messages.at(-1).text, "Uma resposta em vários blocos.");
  assert.equal(result("01", "jsonl").messages.at(-1).text, result("01").messages.at(-1).text);
  assert.equal(result("01", "observer").messages.length, 1, "sem deltas/texto final ao vivo");
});

test("cliente: retomada conserva o histórico; snapshot substitui e não duplica", () => {
  const resumed = result("13");
  assert.equal(resumed.ready.resumed, true);
  assert.deepEqual(resumed.messages.map(m => m.text), ["Guarde CIEL-7.", "Anotado.", "Continue.", "Pronto."]);
  assert.equal(result("14").ready.lost, true);
  const stored = delivery("13", "jsonl").map(f => f.data);
  const snap = decodeFrame("message", JSON.stringify({ snapshot: stored }));
  const loaded = reduceFrame(initialClient("observer"), snap);
  assert.deepEqual(reduceFrame(loaded, snap).view, loaded.view);
  assert.deepEqual(loaded.view.messages, resumed.messages);
  assert.deepEqual(loaded.view.log.map(e => e.type), result("13", "observer").log.map(e => e.type));
  const other = { ...stored[0], chat: "00000000-0000-4000-8000-000000000099" };
  assert.equal(reduceFrame(loaded, { kind: "event", data: other }), loaded);
});

test("SSE incremental: UTF-8, CRLF, múltiplas linhas, sem nome, EOF incompleto", () => {
  const event = delivery("01", "author").find(f => f.data.type === "turn_start").data;
  const json = JSON.stringify({ ...event, prompt: "olá 漢字" });
  const source = `: comentário\r\n\r\ndata: ${json.replace(",", ",\r\ndata: ")}\r\n\r\nevent: turn_end\ndata: {`;
  const parser = createSseParser();
  const frames = [...new TextEncoder().encode(source)].flatMap(byte => parser.push(Uint8Array.of(byte)));
  assert.deepEqual(parser.finish(), []);
  assert.deepEqual(frames, [{ kind: "event", data: JSON.parse(json) }]);
  assert.equal(decodeFrame("futuro", "qualquer formato"), undefined);
  assert.equal(decodeFrame("message", '{"type":"futuro"}'), undefined);
  assert.throws(() => decodeFrame("turn_end", json));
  assert.throws(() => decodeFrame("turn_start", "{}"));
});
