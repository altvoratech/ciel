import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Activity, BarChart3, Wrench, X } from "lucide-react";
import type { Envelope } from "../../core/sse.ts";
import type { ViewModel } from "../../core/view-model.ts";
import { api } from "../api.ts";
import type { ToolSummary } from "../api.ts";
import { logText, logTone, shortTurn, toolErrorLabel, toolOutcome } from "../labels.ts";
import { cn } from "../lib/utils.ts";
import { computeMetrics } from "../metrics.ts";
import type { Metrics } from "../metrics.ts";
import type { Connection } from "../useObserver.ts";
import { CollapsibleCode } from "./primitives.tsx";
import { TONE_TEXT, ToneIcon, toneOf } from "./tone.tsx";
import type { Tone } from "./tone.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { NativeSelect } from "./ui/native-select.tsx";

const FILTERS = {
  all: { label: "Todos", match: () => true },
  tools: { label: "Ferramentas", match: (e: Envelope) => e.type === "tool_start" || e.type === "tool_end" },
  approvals: { label: "Aprovações", match: (e: Envelope) => e.type === "approval_request" || e.type === "approval_decision" },
  problems: { label: "Erros e tentativas", match: (e: Envelope) => logTone(e) === "deny" || logTone(e) === "warn" },
} as const;
type Filter = keyof typeof FILTERS;

const SECTIONS = { events: { label: "Eventos", Icon: Activity }, metrics: { label: "Métricas", Icon: BarChart3 }, functions: { label: "Funções", Icon: Wrench } } as const;
type Section = keyof typeof SECTIONS;

const CONNECTION: Record<Connection, { text: string; tone: "success" | "warning" | "muted" }> = {
  off: { text: "desconectado", tone: "muted" }, connecting: { text: "conectando…", tone: "warning" }, open: { text: "ao vivo", tone: "success" },
};

type Props = { open: boolean; onClose: () => void; chatId: string | null; view: ViewModel; connection: Connection };

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const scroller = "min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 text-xs";

// Painel complementar, não modal: a conversa continua utilizável com ele aberto.
export function LogPanel({ open, onClose, chatId, view, connection }: Props) {
  const [section, setSection] = useState<Section>(() => {
    const stored = localStorage.getItem("ciel.panel");
    return stored === "metrics" || stored === "functions" ? stored : "events";
  });
  useEffect(() => { localStorage.setItem("ciel.panel", section); }, [section]);
  const conn = CONNECTION[connection];

  return (
    <aside id="log-panel" aria-labelledby="log-title" hidden={!open}
      className="log fixed inset-y-0 right-0 z-40 flex w-[min(460px,94vw)] flex-col border-l border-primary/40 bg-surface [contain:layout_style_paint] [&[hidden]]:hidden">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 id="log-title" className="font-mono text-xs font-bold tracking-[0.18em] text-primary uppercase">Execução</h2>
        <Badge tone={conn.tone} className="conn">{conn.text}</Badge>
        <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Fechar painel" onClick={onClose}><X /></Button>
      </div>
      <div className="flex gap-1 border-b border-border px-3 py-2" role="group" aria-label="Seção do painel">
        {(Object.keys(SECTIONS) as Section[]).map(key => {
          const { label, Icon } = SECTIONS[key];
          return (
            <Button key={key} variant="ghost" size="sm" aria-pressed={section === key} onClick={() => setSection(key)}>
              <Icon />{label}
            </Button>
          );
        })}
      </div>
      {section === "events" && <EventsView view={view} open={open} />}
      {section === "metrics" && <MetricsView chatId={chatId} view={view} open={open} />}
      {section === "functions" && <FunctionsView chatId={chatId} view={view} open={open} />}
    </aside>
  );
}

type Group = { turnId: string | null; events: Envelope[] };

// Agrupa por turno e mostra o prompt de sistema só quando ele muda: o mesmo
// texto repetido a cada chamada ao provedor não traz informação nova.
function groupEvents(events: readonly Envelope[]): Group[] {
  const groups: Group[] = [];
  let prompt = "";
  for (const e of events) {
    if (e.type === "system_prompt") {
      const key = `${e.bytes}:${e.preview}`;
      if (key === prompt) continue;
      prompt = key;
    }
    const last = groups.at(-1);
    if (last && last.turnId === e.turnId) last.events.push(e);
    else groups.push({ turnId: e.turnId, events: [e] });
  }
  return groups;
}

function EventsView({ view, open }: { view: ViewModel; open: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const groups = groupEvents(view.log.filter(FILTERS[filter].match).filter(e => logText(e)));
  const count = groups.reduce((sum, g) => sum + g.events.length, 0);

  // Segue o fim só se o usuário já estava no fim.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [count, open]);

  return (
    <>
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <span className="text-xs text-subtle">{count} {count === 1 ? "evento" : "eventos"}</span>
        <label className="log-filter">
          <span className="sr-only">Filtrar eventos</span>
          <NativeSelect value={filter} wrapperClassName="w-44" onChange={e => setFilter(e.target.value as Filter)}>
            {Object.entries(FILTERS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}
          </NativeSelect>
        </label>
      </div>
      <div ref={list} className={cn("log-body", scroller)} tabIndex={0} aria-label="Eventos"
        onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        {count === 0 && <p className="log-empty py-6 text-center text-subtle">Nenhum evento ainda.</p>}
        {groups.map((group, index) => (
          <section key={`${index}-${group.turnId}`} className="mb-3">
            <h3 className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface py-1.5 font-mono text-[11px] text-subtle">
              {group.turnId
                ? <span className="tag font-semibold text-accent" title={group.turnId}>{shortTurn(group.turnId)}</span>
                : <span className="font-semibold">sem turno</span>}
              <time dateTime={group.events[0].ts}>{group.events[0].ts.slice(11, 19)}</time>
            </h3>
            <ol className="mt-1 space-y-0.5">
              {group.events.map(e => {
                const tone = toneOf(logTone(e));
                return (
                  <li key={`${e.seq}-${e.ts}`} className={cn("ln flex items-start gap-2 rounded px-1.5 py-1",
                    tone === "danger" && "bg-danger/[0.07]", tone === "warning" && "bg-warning/[0.06]")}>
                    <ToneIcon tone={tone} className="mt-0.5" />
                    <time dateTime={e.ts} className="shrink-0 font-mono text-subtle tabular-nums">{e.ts.slice(11, 19)}</time>
                    <span className={cn("txt min-w-0 flex-1", e.type === "system_prompt" && "line-clamp-2", tone === "muted" ? "text-muted-foreground" : TONE_TEXT[tone])}>
                      {logText(e)}
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </>
  );
}

const number = new Intl.NumberFormat("pt-BR");
const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const ms = (value: number | null) => value === null ? "—" : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`;

function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="metric-group mt-4" aria-labelledby={id}>
      <h3 id={id} className="mb-2 font-mono text-[11px] font-bold tracking-[0.14em] text-accent uppercase">{title}</h3>
      {children}
    </section>
  );
}

// Recalcula a partir do snapshot quando um turno ou compactação termina.
function MetricsView({ chatId, view, open }: { chatId: string | null; view: ViewModel; open: boolean }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settled = view.log.filter(e => e.type === "turn_end" || e.type === "session_compact").length;

  useEffect(() => {
    if (!open || !chatId) { setMetrics(null); return; }
    let active = true;
    api.events(chatId).then(
      ({ events }) => { if (active) { setMetrics(computeMetrics(events)); setError(null); } },
      err => { if (active) setError(errorText(err)); },
    );
    return () => { active = false; };
  }, [open, chatId, settled]);

  if (!chatId) return <p className="log-empty px-4 py-6 text-subtle">Escolha uma conversa.</p>;
  if (error) return <p className="notice error px-4 py-4 font-medium text-danger">Não foi possível ler as métricas: {error}</p>;
  if (!metrics) return <p className="log-empty px-4 py-6 text-subtle">Carregando…</p>;
  const { turns, tokens, tools, approvals, retries, compactions } = metrics;
  return (
    <div className={scroller} tabIndex={0} aria-label="Métricas">
      <Group id="m-turns" title="Turnos">
        <dl className="metrics grid grid-cols-3 gap-2">
          <Stat label="Total" value={number.format(turns.total)} />
          <Stat label="Concluídos" value={number.format(turns.ok)} tone="success" />
          <Stat label="Com erro" value={number.format(turns.error)} tone={turns.error ? "danger" : undefined} />
          <Stat label="Interrompidos" value={number.format(turns.aborted)} tone={turns.aborted ? "warning" : undefined} />
          <Stat label="Último" value={ms(metrics.durationMs.last)} />
          <Stat label="Média" value={ms(metrics.durationMs.average)} />
        </dl>
      </Group>
      <Group id="m-tokens" title="Tokens e custo">
        <dl className="metrics grid grid-cols-3 gap-2">
          <Stat label="Entrada" value={number.format(tokens.input)} />
          <Stat label="Saída" value={number.format(tokens.output)} />
          <Stat label="Total" value={number.format(tokens.total)} />
          <Stat label="Cache lido" value={number.format(tokens.cacheRead)} />
          <Stat label="Cache gravado" value={number.format(tokens.cacheWrite)} />
          <Stat label="Custo" value={usd.format(metrics.cost)} />
        </dl>
      </Group>
      <Group id="m-prompt" title="Prompt de sistema">
        {metrics.systemPrompt
          ? <p className="metric-note text-muted-foreground"><strong className="text-primary">{number.format(metrics.systemPrompt.bytes)} bytes</strong> · {metrics.systemPrompt.preview}</p>
          : <p className="metric-note text-subtle">Ainda não medido.</p>}
        {metrics.models.length > 0 && <p className="metric-note mt-1 text-muted-foreground">Modelos usados: {metrics.models.join(", ")}</p>}
      </Group>
      <Group id="m-gov" title="Ferramentas e aprovações">
        <dl className="metrics grid grid-cols-3 gap-2">
          <Stat label="Chamadas" value={number.format(tools.calls)} />
          <Stat label="Falharam" value={number.format(tools.errors)} tone={tools.errors ? "danger" : undefined} />
          <Stat label="Aprovadas" value={number.format(approvals.allow)} tone="success" />
          <Stat label="Negadas por você" value={number.format(approvals.deny)} tone={approvals.deny ? "danger" : undefined} />
          <Stat label="Canceladas" value={number.format(approvals.cancel)} tone={approvals.cancel ? "warning" : undefined} />
          <Stat label="Sem interface" value={number.format(approvals.no_ui)} tone={approvals.no_ui ? "warning" : undefined} />
        </dl>
        {tools.byName.length > 0 && (
          <p className="metric-note mt-2 font-mono text-muted-foreground">{tools.byName.map(([name, count]) => `${name} ×${count}`).join(" · ")}</p>
        )}
        {metrics.lastToolError && <p className="metric-note mt-1 font-mono text-danger">Última falha com detalhe: {metrics.lastToolError}</p>}
      </Group>
      <Group id="m-prov" title="Provedor e contexto">
        <dl className="metrics grid grid-cols-2 gap-2">
          <Stat label="Novas tentativas" value={number.format(retries.started)} tone={retries.started ? "warning" : undefined} />
          <Stat label="Recuperadas" value={number.format(retries.recovered)} />
          <Stat label="Respostas HTTP ≥ 400" value={number.format(metrics.providerResponses)} />
          <Stat label="Compactações" value={`${compactions.ok} ok · ${compactions.failed} falhas`} />
        </dl>
      </Group>
      <p className="metric-source mt-4 text-[11px] text-subtle">Fonte: até 1000 eventos desta conversa desde o início do servidor.</p>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div className="stat rounded-md border border-border bg-muted/50 px-2.5 py-2">
      <dt className="text-[11px] text-subtle">{label}</dt>
      <dd className={cn("mt-0.5 text-base font-semibold tabular-nums text-foreground", tone && TONE_TEXT[tone])}>{value}</dd>
    </div>
  );
}

function FunctionsView({ chatId, view, open }: { chatId: string | null; view: ViewModel; open: boolean }) {
  const [tools, setTools] = useState<ToolSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !chatId) { setTools(null); return; }
    let active = true;
    api.functions(chatId).then(
      result => { if (active) { setTools(result.tools); setError(null); } },
      err => { if (active) setError(errorText(err)); },
    );
    return () => { active = false; };
  }, [open, chatId]);

  const calls = view.tools.toReversed().slice(0, 30);
  const running = view.turn.status === "streaming" || view.turn.status === "awaiting_approval";
  return (
    <div className={scroller} tabIndex={0} aria-label="Funções">
      <Group id="f-avail" title="Disponíveis nesta sessão">
        {!chatId && <p className="log-empty text-subtle">Escolha uma conversa.</p>}
        {error && <p className="notice error font-medium text-danger">Não foi possível listar as funções: {error}</p>}
        {chatId && !error && !tools && <p className="log-empty text-subtle">Carregando…</p>}
        {tools && (
          <ul className="fn-list divide-y divide-border">
            {tools.map(tool => (
              <li key={tool.name} className="fn py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <code className="font-mono text-[13px] text-foreground">{tool.name}</code>
                  <Badge tone={tool.active ? "success" : "muted"}>{tool.active ? "ativa" : "inativa"}</Badge>
                  {tool.mayRequireApproval && <Badge tone="accent">pode exigir aprovação</Badge>}
                </div>
                {tool.description && <p className="fn-desc mt-1 line-clamp-2 text-muted-foreground">{tool.description.split("\n")[0]}</p>}
              </li>
            ))}
          </ul>
        )}
      </Group>
      <Group id="f-calls" title="Chamadas recentes">
        {calls.length === 0 && <p className="log-empty text-subtle">Nenhuma chamada nesta conversa.</p>}
        <ul className="fn-list divide-y divide-border">
          {calls.map(tool => {
            const state = toolOutcome(tool, view.approvals.find(a => a.id === tool.approvalId), running && tool.turnId === view.turn.id);
            const tone = toneOf(state.tone);
            return (
              <li key={`${tool.turnId}-${tool.id}`} className="fn py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <ToneIcon tone={tone} />
                  <code className="font-mono text-[13px] text-foreground">{tool.name}</code>
                  <span className={TONE_TEXT[tone]}>{state.text}</span>
                  {tool.turnId && <span className="tag ml-auto font-mono text-accent" title={tool.turnId}>{shortTurn(tool.turnId)}</span>}
                </div>
                {tool.input && <CollapsibleCode text={JSON.stringify(tool.input, null, 2)} language="JSON" />}
                {tool.detail && <p className="metric-note font-mono text-danger">{tool.isError ? toolErrorLabel(tool.name, tool.detail) : tool.detail}</p>}
              </li>
            );
          })}
        </ul>
      </Group>
    </div>
  );
}
