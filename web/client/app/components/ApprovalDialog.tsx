import { useEffect, useRef, useState } from "react";
import { Check, ShieldAlert, X } from "lucide-react";
import type { ViewModel } from "../../core/view-model.ts";
import type { Decision } from "../api.ts";
import { Button } from "./ui/button.tsx";

type Props = { request: ViewModel["approval"]; onDecide: (id: string, decision: Decision) => Promise<void> };

// Modal nativo. Fechar sem escolher não pode virar recusa: `closedby="none"`
// e o `cancel` (Esc, gesto de voltar) é anulado. O foco inicial vai para Negar.
export function ApprovalDialog({ request, onDecide }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const deny = useRef<HTMLButtonElement>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    setSending(false);
    if (request && !el.open) {
      el.showModal();
      deny.current?.focus();
    } else if (!request && el.open) el.close();
  }, [request?.id]);

  async function decide(decision: Decision) {
    if (!request) return;
    setSending(true);
    try { await onDecide(request.id, decision); }
    finally { setSending(false); }
  }

  return (
    <dialog ref={dialog} aria-labelledby="approval-title" aria-describedby="approval-help"
      className="approval m-auto w-[min(36rem,94vw)] rounded-lg border border-accent/60 bg-elevated p-5 text-foreground shadow-[0_0_0_1px_rgb(232_121_249/.25),0_0_32px_rgb(232_121_249/.18)] backdrop:bg-[#02040a]/80"
      {...({ closedby: "none" } as Record<string, string>)} onCancel={event => event.preventDefault()}>
      {request && (
        <>
          <h1 id="approval-title" className="flex items-center gap-2 text-base font-semibold text-accent">
            <ShieldAlert aria-hidden className="size-5" />Permitir {request.tool}?
          </h1>
          <p id="approval-help" className="mt-1 text-sm text-muted-foreground">O agente pediu para executar esta ferramenta. Esc não decide: escolha uma das opções.</p>
          <pre className="approval-input mt-3 max-h-64 overflow-auto rounded-md border border-border-strong bg-[#03070f] p-3 font-mono text-[13px] whitespace-pre-wrap text-[#c7f9ff]"
            tabIndex={0} aria-label="Argumentos da ferramenta">{JSON.stringify(request.input, null, 2)}</pre>
          <div className="mt-4 flex justify-end gap-2">
            <Button ref={deny} variant="destructive" disabled={sending} onClick={() => decide("deny")}><X />Negar</Button>
            <Button variant="outline" disabled={sending} onClick={() => decide("allow")}><Check />Permitir uma vez</Button>
          </div>
        </>
      )}
    </dialog>
  );
}
