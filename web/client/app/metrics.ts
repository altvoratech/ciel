import type { Envelope } from "../core/sse.ts";

// Projeção pura dos eventos persistidos. Nada aqui é estimado: só soma fatos do log.
export type Metrics = {
  lastToolError: string | null;
  turns: { total: number; ok: number; error: number; aborted: number; open: number };
  durationMs: { last: number | null; average: number | null };
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
  systemPrompt: { bytes: number; preview: string } | null;
  tools: { calls: number; errors: number; byName: [string, number][] };
  approvals: { allow: number; deny: number; cancel: number; no_ui: number };
  retries: { started: number; recovered: number; failed: number };
  providerResponses: number;
  compactions: { ok: number; failed: number };
  models: string[];
};

export function computeMetrics(events: readonly Envelope[]): Metrics {
  const m: Metrics = {
    lastToolError: null,
    turns: { total: 0, ok: 0, error: 0, aborted: 0, open: 0 },
    durationMs: { last: null, average: null },
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    systemPrompt: null,
    tools: { calls: 0, errors: 0, byName: [] },
    approvals: { allow: 0, deny: 0, cancel: 0, no_ui: 0 },
    retries: { started: 0, recovered: 0, failed: 0 },
    providerResponses: 0,
    compactions: { ok: 0, failed: 0 },
    models: [],
  };
  const durations: number[] = [];
  const byName = new Map<string, number>();
  const models = new Set<string>();
  for (const e of events) {
    switch (e.type) {
      case "turn_start":
        m.turns.total++;
        if (e.model) models.add(e.model);
        break;
      case "turn_end":
        m.turns[e.outcome]++;
        durations.push(e.ms);
        break;
      case "usage":
        m.tokens.input += e.input;
        m.tokens.output += e.output;
        m.tokens.cacheRead += e.cacheRead;
        m.tokens.cacheWrite += e.cacheWrite;
        m.tokens.total += e.totalTokens;
        m.cost += e.costTotal;
        break;
      case "system_prompt": m.systemPrompt = { bytes: e.bytes, preview: e.preview }; break;
      case "tool_start":
        m.tools.calls++;
        byName.set(e.name, (byName.get(e.name) ?? 0) + 1);
        break;
      case "tool_end":
        if (e.isError) {
          m.tools.errors++;
          if (e.detail) m.lastToolError = `${e.name}: ${e.detail}`;
        }
        break;
      case "approval_decision": m.approvals[e.outcome]++; break;
      case "provider_retry":
        if (e.phase === "start") m.retries.started++;
        else if (e.success) m.retries.recovered++;
        else m.retries.failed++;
        break;
      case "provider_error": m.providerResponses++; break;
      case "session_compact": m.compactions[e.phase === "end" ? "ok" : "failed"]++; break;
    }
  }
  m.turns.open = m.turns.total - m.turns.ok - m.turns.error - m.turns.aborted;
  if (durations.length) {
    m.durationMs.last = durations.at(-1)!;
    m.durationMs.average = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
  }
  m.tools.byName = [...byName].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  m.models = [...models];
  return m;
}
