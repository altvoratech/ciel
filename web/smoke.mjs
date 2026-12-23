// Real HTTP, RPC, policy and terminal with an offline OpenAI-compatible fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { createSseParser } from "./client/core/sse.ts";

const home = mkdtempSync(join(tmpdir(), "ciel-web-"));
const cwd = join(home, "project");
const profile = join(home, ".ciel", "agent");
const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, CIEL_OFFLINE: "1", SystemRoot: process.env.SystemRoot };
const bin = resolve(import.meta.dirname, "../bin");
const requests = [];
let retry = true;
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  const last = request.messages.at(-1);
  const text = Array.isArray(last.content) ? last.content.map(p => p.text).join("") : last.content;
  const delta = { role: "assistant" };
  if (text === "failure" || (text === "retry" && retry)) {
    const code = text === "retry" ? 503 : 401;
    if (code === 503) retry = false;
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: code === 503 ? "Service Unavailable" : "Unauthorized" } }));
    return;
  }
  if (last.role === "user" && text.startsWith("write-")) {
    delta.tool_calls = [{ index: 0, id: `call_${requests.length}`, type: "function",
      function: { name: "write", arguments: JSON.stringify({ path: join(home, text), content: "approved" }) } }];
  } else if (last.role === "user" && text === "read") {
    delta.tool_calls = [{ index: 0, id: `call_${requests.length}`, type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "local.txt" }) } }];
  } else delta.content = `Resposta ${request.model}`;
  const choice = { index: 0, delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: request.model, choices: [choice] })}\n\ndata: [DONE]\n\n`);
});
let child, exited, base;
async function start() {
  child = spawn(process.argv[2] ? resolve(process.argv[2]) : join(bin, "ciel-server"), [], {
    cwd, env: { ...env, GOCOVERDIR: process.env.GOCOVERDIR }, stdio: ["ignore", "pipe", "inherit"],
  });
  exited = once(child, "exit");
  [base] = await once(createInterface({ input: child.stdout }), "line");
}
async function stop() {
  child.kill();
  const [code] = await exited;
  assert.equal(code, 0);
}
async function http(path, data, status = 200) {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(20000), ...(data && {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  }) });
  if (res.status !== status) assert.fail(`${path}: ${res.status}: ${await res.text()}`);
  return res;
}
async function json(path, data, status) {
  return (await http(path, data, status)).json();
}
async function send(chatId, text, review) {
  const response = await http("/chat", { chatId, text });
  const parser = createSseParser();
  const events = [];
  for await (const chunk of response.body) {
    for (const { kind, data } of parser.push(chunk)) {
      if (kind === "ready") assert.equal(data.chatId, chatId);
      else assert.equal(data.chat, chatId);
      events.push(data);
      if (data.type === "approval_request") {
        assert.ok(review, "unexpected approval");
        await review(data);
      }
    }
  }
  assert.equal(events.at(-1).type, "turn_end");
  return events;
}
try {
  mkdirSync(cwd);
  env.TMPDIR = join(home, "tmp");
  mkdirSync(env.TMPDIR);
  mkdirSync(profile, { recursive: true });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const settings = JSON.stringify({ defaultProvider: "fixture", defaultModel: "local",
    retry: { maxRetries: 1, baseDelayMs: 1, provider: { maxRetries: 0 } } });
  writeFileSync(join(profile, "settings.json"), settings);
  writeFileSync(join(profile, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "private-fixture" } }));
  writeFileSync(join(profile, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, api: "openai-completions", models: [{ id: "local" }, { id: "second" }],
  } } }));
  await start();
  assert.match(await (await http("/")).text(), /<title>Ciel/);
  assert.equal((await fetch(base + "/chats", { headers: { Origin: "https://example.org" } })).status, 403);
  await http("/chats", { cwd: "relative" }, 400);
  const { chatId } = await json("/chats", {});
  const other = (await json("/chats", {})).chatId;
  const catalog = await json(`/models?chat=${chatId}`);
  assert.ok(catalog.models.some(m => m.id === "second"));
  assert.doesNotMatch(JSON.stringify(catalog), /private-fixture|baseUrl|headers/);
  await http("/model", { chatId, provider: "fixture", modelId: "second" });
  await http("/mode", { chatId, mode: "ask" }, 400);
  assert.equal((await json("/mode", { chatId, mode: "analise" })).mode, "analise");
  assert.equal((await json(`/models?chat=${chatId}`)).mode, "analise");
  assert.equal(requests.length, 0);
  await http("/mode", { chatId, mode: "plan" });
  const first = await send(chatId, "web-1");
  assert.equal(first.at(-1).outcome, "ok", JSON.stringify(first));
  assert.equal(first.find(e => e.type === "assistant_text").text, "Resposta second");
  assert.ok(first.some(e => e.type === "system_prompt" && e.bytes > 0));
  assert.ok(first.some(e => e.type === "text_delta"));
  assert.ok(!requests.at(-1).tools.some(t => t.function.name === "bash"));
  await stop();
  const cli = (...args) => {
    const result = promisify(execFile)(join(bin, "ciel"), ["--no-extensions", "-p", ...args], { cwd, env, timeout: 20000 });
    result.child.stdin.end();
    return result;
  };
  await cli("--session-id", first[0].sessionId, "terminal-2");
  assert.match(JSON.stringify(requests.at(-1).messages), /web-1/);
  await cli("--session-id", "terminal-only", "terminal-first");
  await start();
  const discovered = (await json("/chats")).chats.find(c => ![chatId, other].includes(c.chatId));
  assert.ok(discovered);
  assert.ok((await json(`/history?chat=${discovered.chatId}`)).rows.some(r => r.text === "terminal-first"));
  assert.equal((await json(`/models?chat=${chatId}`)).mode, "plan");
  assert.ok((await json(`/history?chat=${chatId}`)).rows.some(r => r.text === "terminal-2"));
  const resumed = await send(chatId, "web-3");
  assert.equal(resumed[0].resumed, true);
  assert.equal(requests.at(-1).model, "second");
  assert.match(JSON.stringify(requests.at(-1).messages), /terminal-2/);
  assert.equal(readFileSync(join(profile, "settings.json"), "utf8"), settings);
  await http("/mode", { chatId, mode: "build" });
  for (const decision of ["allow", "deny", "abort"]) {
    const text = `write-${decision}`;
    const events = await send(chatId, text, async ({ id, tool }) => {
      assert.equal(tool, "write");
      assert.equal((await json(`/pending?chat=${chatId}`)).pending[0].id, id);
      assert.ok((await json(`/history?chat=${chatId}`)).rows.some(r => r.text === text));
      assert.equal((await json(`/models?chat=${other}`)).current.id, "local");
      await http("/chat", { chatId, text: "race" }, 409);
      await http("/mode", { chatId, mode: "plan" }, 409);
      await http("/approve", { chatId: other, id, decision: "allow" }, 404);
      if (decision === "abort") await http("/abort", { chatId });
      else await http("/approve", { chatId, id, decision });
      await http("/approve", { chatId, id, decision: "allow" }, 404);
    });
    const order = events.map(e => e.type).filter(t => t?.startsWith("approval") || t?.startsWith("tool_"));
    assert.deepEqual(order, ["approval_request", "approval_decision", "tool_start", "tool_end"], JSON.stringify(events));
    assert.equal(events.find(e => e.type === "tool_end").isError, decision !== "allow");
    assert.equal(existsSync(join(home, text)), decision === "allow");
  }
  const folder = join(home, "other");
  mkdirSync(folder);
  writeFileSync(join(folder, "local.txt"), "other-project");
  const project = await json("/chats", { cwd: folder });
  await send(project.chatId, "read");
  assert.match(JSON.stringify(requests.at(-1).messages), /other-project/);
  assert.ok((await json("/chats")).chats.some(c => c.chatId === chatId));
  const failure = await send(other, "failure");
  assert.equal(failure.at(-1).outcome, "error");
  assert.ok(failure.some(e => e.type === "turn_error"));
  const recovered = await send(other, "retry");
  assert.equal(recovered.at(-1).outcome, "ok");
  assert.ok(recovered.some(e => e.type === "provider_error" && e.status === 503));
  assert.deepEqual(recovered.filter(e => e.type === "provider_retry").map(e => e.phase), ["start", "end"]);

  const observer = await http(`/events?chat=${chatId}&live=1`);
  const author = await http("/chat", { chatId, text: "write-disconnect" });
  const parser = createSseParser();
  let pending;
  for await (const chunk of author.body) {
    pending = parser.push(chunk).find(f => f.data.type === "approval_request");
    if (pending) break; // cancelling the response stream disconnects the author
  }
  assert.ok(pending);
  const observed = [];
  const live = createSseParser();
  for await (const chunk of observer.body) {
    observed.push(...live.push(chunk));
    if (observed.at(-1)?.data.type === "turn_end") break;
  }
  assert.equal(observed[0].kind, "snapshot");
  assert.equal(observed.find(f => f.data.type === "approval_decision").data.by, "disconnect");
  assert.equal(observed.at(-1).data.outcome, "aborted");
  assert.ok(!observed.some(f => ["text_delta", "usage", "assistant_text"].includes(f.data.type)));
  await http("/approve", { chatId, id: pending.data.id, decision: "allow" }, 404);
  assert.ok(!existsSync(join(home, "write-disconnect")));

  const sessions = join(profile, "sessions");
  const file = readdirSync(sessions, { recursive: true }).find(f => f.endsWith(`_${first[0].sessionId}.jsonl`));
  rmSync(join(sessions, file));
  const lost = await send(chatId, "restart");
  assert.equal(lost[0].lost, true);
  assert.equal(lost[0].resumed, false);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /terminal-2/);
  assert.equal((await json(`/history?chat=${chatId}`)).lost, false);
  const shutdown = await send(chatId, "write-shutdown", () => { child.kill(); });
  assert.equal(shutdown.find(e => e.type === "approval_decision").by, "shutdown");
  assert.equal(shutdown.at(-1).outcome, "aborted");
  assert.equal((await exited)[0], 0);
  assert.ok(!existsSync(join(home, "write-shutdown")));
  console.log("Web: SSE, isolation, approvals, abort, mode, model and terminal round trip passed.");
} finally {
  if (child?.exitCode === null) await stop();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
