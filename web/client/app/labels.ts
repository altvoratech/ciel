// Textos de governança. Cada desfecho tem uma frase própria: só `deny` diz que
// o usuário recusou; cancelamento, ausência de interface e erro não usam essa frase.

import type { Approval, Status, Tool, ViewModel } from "../core/view-model.ts";
import type { Envelope } from "../core/sse.ts";

type Decision = NonNullable<Approval["decision"]>;

const CANCEL: Record<string, string> = {
  disconnect: "Cancelado: a interface desconectou",
  shutdown: "Cancelado: o servidor foi encerrado",
  abort: "Cancelado: o turno foi interrompido",
};

export function decisionLabel(decision: Decision): string {
  switch (decision.outcome) {
    case "allow": return "Aprovado por você";
    case "deny": return "Negado por você";
    case "no_ui": return "Bloqueado: nenhuma interface podia aprovar";
    case "cancel": return CANCEL[decision.by] ?? `Cancelado${decision.reason ? `: ${decision.reason}` : ""}`;
  }
}

export const TURN_LABEL: Record<Status, string> = {
  idle: "Pronto",
  streaming: "Gerando resposta…",
  awaiting_approval: "Aguardando sua aprovação",
  ok: "Turno concluído",
  error: "Turno com erro",
  aborted: "Turno interrompido",
  sem_desfecho: "Conexão encerrada antes do desfecho do turno",
};

export function statusText(view: ViewModel): string {
  const { turn, retry } = view;
  if (turn.status === "streaming" && retry?.phase === "start") {
    return `Nova tentativa ${retry.attempt}/${retry.maxAttempts} após falha do provedor…`;
  }
  if (turn.status === "error" && turn.error) return `${TURN_LABEL.error}: ${turn.error}`;
  return TURN_LABEL[turn.status];
}

// O id completo do turno fica no `title`; na tela basta `t1`, `t2`…
export const shortTurn = (turnId: string) => /-(t\d+)$/.exec(turnId)?.[1] ?? turnId;

export function logText(e: Envelope): string {
  switch (e.type) {
    case "turn_start": return `Você: ${e.prompt}${e.model ? ` · ${e.model}` : ""}`;
    case "turn_end": return TURN_LABEL[e.outcome];
    case "turn_error": return e.error;
    case "system_prompt": return `Prompt de sistema: ${e.bytes} bytes · ${e.preview}`;
    case "tool_start": return `→ ${e.name}`;
    case "tool_end": return `${e.name}${e.ms != null ? ` · ${e.ms} ms` : ""}${e.isError ? " · erro" : ""}`;
    case "approval_request": return `Aprovação pendente: ${e.tool}`;
    case "approval_decision": return `${e.tool}: ${decisionLabel(e)}`;
    // Resposta de uma chamada ao provedor; o desfecho do turno é o turn_end.
    case "provider_error": return `HTTP ${e.status} numa chamada ao provedor (resposta intermediária)`;
    case "provider_retry":
      return e.phase === "start" ? `Nova tentativa ${e.attempt}/${e.maxAttempts} em ${e.delayMs} ms`
        : `Tentativa ${e.attempt} ${e.success ? "recuperou a resposta" : "falhou"}`;
    case "session_compact": return `Compactação ${e.phase === "end" ? "concluída" : "falhou"}${e.error ? `: ${e.error}` : ""}`;
    default: return "";
  }
}

export function logTone(e: Envelope): "ok" | "deny" | "warn" | "dim" {
  if (e.type === "approval_decision") return e.outcome === "allow" ? "ok" : e.outcome === "deny" ? "deny" : "warn";
  if (e.type === "turn_error" || (e.type === "turn_end" && e.outcome === "error") || (e.type === "tool_end" && e.isError)) return "deny";
  if (e.type === "provider_error" || e.type === "provider_retry" || (e.type === "turn_end" && e.outcome === "aborted")) return "warn";
  return "dim";
}

// Estado de uma chamada de ferramenta, com a decisão de aprovação quando houver.
export function toolErrorLabel(name: string, detail: string): string {
  return detail === `Tool ${name} not found` ? `${name} não está disponível no modo atual` : detail;
}

export function toolOutcome(tool: Tool, approval: Approval | undefined, running: boolean): { text: string; tone: string } {
  const decision = approval?.decision;
  if (decision && decision.outcome !== "allow") return { text: decisionLabel(decision), tone: decision.outcome === "deny" ? "deny" : "warn" };
  if (approval && !decision) {
    return running ? { text: "Aguardando sua aprovação", tone: "warn" } : { text: "Sem decisão registrada nesta conexão", tone: "warn" };
  }
  const prefix = decision ? `${decisionLabel(decision)} · ` : "";
  if (tool.isError === undefined) return { text: `${prefix}${running ? "em andamento" : "sem resultado"}`, tone: "dim" };
  const ms = tool.ms != null ? ` · ${tool.ms} ms` : "";
  return tool.isError ? { text: `${prefix}falhou${ms}`, tone: "deny" } : { text: `${prefix}concluída${ms}`, tone: decision ? "ok" : "dim" };
}

// Modelo efetivamente usado num turno (fato do turn_start, não a seleção atual).
export function turnModel(view: ViewModel, turnId: string): string | null {
  for (const e of view.log) if (e.type === "turn_start" && e.turnId === turnId) return e.model ?? null;
  return null;
}
