import { FileWarning, MessageSquareDashed } from "lucide-react";
import type { ReactNode } from "react";
import type { Approval, Status, ViewModel } from "../../core/view-model.ts";
import type { HistoryRow } from "../api.ts";
import { decisionLabel, toolErrorLabel, toolOutcome, turnModel, TURN_LABEL } from "../labels.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, ThinkingBlock } from "./primitives.tsx";
import { TONE_TEXT, ToneIcon, toneOf } from "./tone.tsx";

type Props = { history: readonly HistoryRow[]; view: ViewModel; pending: string | null; lost?: boolean };

const TERMINAL_NOTICE = new Set<Status>(["error", "aborted", "sem_desfecho"]);

function outcomeOf(view: ViewModel, turnId: string): { status?: Status; error?: string } {
  if (turnId === view.turn.id) return { status: view.turn.status, error: view.turn.error };
  let status: Status | undefined, error: string | undefined;
  for (const e of view.log) {
    if (e.turnId !== turnId) continue;
    if (e.type === "turn_end") status = e.outcome;
    if (e.type === "turn_error") error = e.error;
  }
  return { status, error };
}

function UserMessage({ text, pending }: { text: string; pending?: boolean }) {
  return (
    <article className={cn("msg user ml-auto w-fit max-w-[85%] rounded-lg border px-4 py-2.5",
      pending ? "border-dashed border-warning/40" : "border-warning/25 bg-warning/[0.06]")}>
      <p className="who mb-0.5 text-[11px] font-semibold tracking-wider text-warning uppercase">{pending ? "Você · enviando" : "Você"}</p>
      <p className="plain whitespace-pre-wrap">{text}</p>
    </article>
  );
}

// Resposta do assistente: texto em prosa com um filete de acento, sem cartão.
// Uma só ação de copiar por mensagem, com o Markdown original.
function AssistantMessage({ model, copy, busy, children }: { model?: string | null; copy?: string; busy?: boolean; children: ReactNode }) {
  return (
    <article className="msg assistant reveal-scope border-l-2 border-primary/40 pl-4" aria-busy={busy || undefined}>
      <header className="mb-1 flex min-h-7 items-center gap-2">
        <p className="who text-[11px] font-semibold tracking-wider text-primary uppercase">
          ciel{model && <span className="who-model font-normal tracking-normal text-subtle normal-case"> · {model}</span>}
        </p>
        {copy && !busy && <CopyButton className="reveal ml-auto" label="Copiar resposta" text={copy} />}
      </header>
      {children}
    </article>
  );
}

function Outcome({ status, error }: { status: Status; error?: string }) {
  const tone = status === "error" ? "danger" : "warning";
  return (
    <p className={cn("outcome mt-3 flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
      tone === "danger" ? "border-danger/40 bg-danger/10" : "border-warning/40 bg-warning/[0.08]", TONE_TEXT[tone])}>
      <ToneIcon tone={tone} className="size-4" />{TURN_LABEL[status]}{error ? `: ${error}` : ""}
    </p>
  );
}

function Turn({ view, turnId }: { view: ViewModel; turnId: string }) {
  const messages = view.messages.filter(m => m.turnId === turnId);
  const tools = view.tools.filter(t => t.turnId === turnId);
  const linked = new Set(tools.map(t => t.approvalId).filter(Boolean));
  const loose = view.approvals.filter(a => (a.request ?? a.decision)?.turnId === turnId && !linked.has(a.id) && a.decision);
  const { status, error } = outcomeOf(view, turnId);
  const running = status === "streaming" || status === "awaiting_approval";
  const users = messages.filter(m => m.role === "user");
  const answers = messages.filter(m => m.role === "assistant");
  const copy = answers.map(m => m.text).filter(Boolean).join("\n\n");
  const visible = tools.length > 0 || loose.length > 0 || answers.length > 0 || (status && TERMINAL_NOTICE.has(status));
  return (
    <>
      {users.map((m, i) => <UserMessage key={`u${i}`} text={m.text} />)}
      {visible && (
        <AssistantMessage model={turnModel(view, turnId)} copy={copy} busy={running}>
          {answers.map((m, i) => m.thinking && <ThinkingBlock key={`t${i}`} text={m.thinking} />)}
          {tools.length > 0 && <ToolList view={view} tools={tools} running={running} />}
          {loose.map(a => a.decision && (
            <p key={a.id} className="decision my-1 flex items-center gap-2 text-sm text-warning">
              <ToneIcon tone="warning" />{a.decision.tool}: {decisionLabel(a.decision)}
            </p>
          ))}
          {answers.map((m, i) => m.text ? <Markdown key={`a${i}`} text={m.text} /> : null)}
          {running && <span aria-hidden className="stream-caret text-primary">▍</span>}
          {status && TERMINAL_NOTICE.has(status) && <Outcome status={status} error={error} />}
        </AssistantMessage>
      )}
    </>
  );
}

function ToolList({ view, tools, running }: { view: ViewModel; tools: ViewModel["tools"]; running: boolean }) {
  return (
    <ul className="tools my-2 space-y-1 rounded-md border border-border bg-surface/70 px-3 py-2 text-[13px]" aria-label="Ferramentas">
      {tools.map(tool => {
        const approval: Approval | undefined = view.approvals.find(a => a.id === tool.approvalId);
        const state = toolOutcome(tool, approval, running);
        const tone = toneOf(state.tone);
        // A decisão já explica o bloqueio; o detalhe só aparece em falha da própria ferramenta.
        const decided = approval?.decision && approval.decision.outcome !== "allow";
        return (
          <li key={tool.id} className="tool flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <ToneIcon tone={tone} />
            <code className="font-mono text-foreground">{tool.name}</code>
            <span className={TONE_TEXT[tone]}>{state.text}</span>
            {tool.detail && !decided && <span className="basis-full pl-5 font-mono text-xs text-danger">{tool.isError ? toolErrorLabel(tool.name, tool.detail) : tool.detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function HistoryMessage({ row }: { row: HistoryRow }) {
  if (row.role === "user") return <UserMessage text={row.text} />;
  return (
    <AssistantMessage copy={row.text}>
      {row.thinking && <ThinkingBlock text={row.thinking} />}
      {row.text && <Markdown text={row.text} />}
      {row.tools?.length ? <p className="tools-summary mt-1 font-mono text-xs text-subtle">Ferramentas: {row.tools.join(", ")}</p> : null}
      {row.toolErrors?.map((failure, index) => (
        <p key={index} className="notice error mt-1 flex items-center gap-2 font-mono text-xs text-danger">
          <ToneIcon tone="danger" />{failure.name}: {toolErrorLabel(failure.name, failure.detail)}
        </p>
      ))}
    </AssistantMessage>
  );
}

export function Transcript({ history, view, pending, lost }: Props) {
  const turns = [...new Set([...view.messages, ...view.tools].map(item => item.turnId).filter((id): id is string => id !== null))];
  const empty = history.length === 0 && turns.length === 0 && !pending;
  return (
    <section className="transcript mx-auto flex max-w-3xl flex-col gap-5 py-6" aria-label="Conversa">
      {lost && (
        <p className="notice warn flex items-center gap-2 rounded-md border border-warning/40 bg-warning/[0.08] px-3 py-2 text-sm font-medium text-warning">
          <FileWarning aria-hidden className="size-4 shrink-0" />
          O arquivo desta conversa não foi encontrado; a próxima mensagem começa um contexto novo.
        </p>
      )}
      {empty && (
        <div className="empty flex flex-col items-center gap-2 py-20 text-center">
          <MessageSquareDashed aria-hidden className="size-8 text-primary/70" />
          <p className="font-medium">Nenhuma mensagem ainda.</p>
          <p className="max-w-sm text-sm text-muted-foreground">Leituras rodam direto. Escrever, editar ou executar comandos pede a sua aprovação.</p>
        </div>
      )}
      {history.map((row, i) => <HistoryMessage key={`h${i}`} row={row} />)}
      {turns.map(turnId => <Turn key={turnId} view={view} turnId={turnId} />)}
      {pending && <UserMessage text={pending} pending />}
    </section>
  );
}
