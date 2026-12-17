import { describe, expect, test } from "vitest";
import { computeMetrics } from "./metrics.ts";
import { storedEvents } from "./test-utils.ts";

// As métricas são uma projeção do canal persistido: mesmas gravações do contrato.
describe("computeMetrics", () => {
  test("negar conta como recusa do usuário, não como erro de turno", () => {
    const m = computeMetrics(storedEvents("04"));
    expect(m.turns).toEqual({ total: 1, ok: 1, error: 0, aborted: 0, open: 0 });
    expect(m.approvals).toEqual({ allow: 0, deny: 1, cancel: 0, no_ui: 0 });
    expect(m.tools).toEqual({ calls: 1, errors: 1, byName: [["write", 1]] });
  });

  test("cancelamentos, ausência de interface e erro terminal têm contadores próprios", () => {
    expect(computeMetrics(storedEvents("05")).approvals.cancel).toBe(1);
    expect(computeMetrics(storedEvents("07")).approvals.no_ui).toBe(1);
    expect(computeMetrics(storedEvents("08")).turns.error).toBe(1);
    expect(computeMetrics(storedEvents("11")).turns.aborted).toBe(1);
  });

  test("retry recuperado, resposta HTTP intermediária e compactação", () => {
    const retry = computeMetrics(storedEvents("09"));
    expect(retry.retries).toEqual({ started: 1, recovered: 1, failed: 0 });
    expect(retry.providerResponses).toBe(1);
    expect(retry.turns.ok).toBe(1);
    expect(computeMetrics(storedEvents("10")).compactions).toEqual({ ok: 1, failed: 0 });
  });

  test("tokens e custo somam cada `usage`; prompt e modelos vêm do último fato", () => {
    const events = storedEvents("17");
    const usage = events.filter(e => e.type === "usage");
    const m = computeMetrics(events);
    expect(usage.length).toBeGreaterThan(1);
    expect(m.tokens.total).toBe(usage.reduce((sum, e) => sum + (e.type === "usage" ? e.totalTokens : 0), 0));
    expect(m.models).toEqual(["faux/faux-2"]);
    expect(m.systemPrompt?.bytes).toBe(178);
    expect(m.durationMs.average).toBe(0);
  });

  test("turno sem desfecho no log aparece como em aberto", () => {
    const events = storedEvents("01").filter(e => e.type !== "turn_end");
    expect(computeMetrics(events).turns).toMatchObject({ total: 1, open: 1 });
    expect(computeMetrics([]).durationMs).toEqual({ last: null, average: null });
  });
});
