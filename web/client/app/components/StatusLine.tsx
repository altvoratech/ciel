import { TriangleAlert, X } from "lucide-react";
import type { Status, ViewModel } from "../../core/view-model.ts";
import { statusText } from "../labels.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

type Props = { view: ViewModel; busy: boolean; notice: string | null; onDismiss: () => void };

const STATUS_STYLE: Record<Status, { text: string; dot: string }> = {
  idle: { text: "text-muted-foreground", dot: "bg-subtle" },
  streaming: { text: "text-primary font-medium", dot: "bg-primary live" },
  awaiting_approval: { text: "text-accent font-semibold", dot: "bg-accent live" },
  ok: { text: "text-success", dot: "bg-success" },
  error: { text: "text-danger font-semibold", dot: "bg-danger" },
  aborted: { text: "text-warning font-medium", dot: "bg-warning" },
  sem_desfecho: { text: "text-warning font-medium", dot: "bg-warning" },
};

// `status` anuncia mudanças de estado do turno; `alert` só falhas de transporte/HTTP.
export function StatusLine({ view, busy, notice, onDismiss }: Props) {
  const sending = busy && view.turn.status === "idle";
  const text = sending ? "Enviando…" : statusText(view);
  const style = sending ? STATUS_STYLE.streaming : STATUS_STYLE[view.turn.status];
  return (
    <div className="status-line flex flex-wrap items-center gap-x-4 gap-y-1 pb-2 text-xs">
      <p role="status" className={cn("status flex items-center gap-2", style.text)}>
        <span aria-hidden className={cn("status-dot size-2 shrink-0 rounded-full", style.dot)} />{text}
      </p>
      <div role="alert" className="min-w-0 flex-1">
        {notice && (
          <p className="notice error flex items-center gap-2 rounded-md border border-danger/40 bg-danger/10 py-0.5 pl-2.5 pr-0.5 font-medium text-danger">
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{notice}</span>
            <Button variant="ghost" size="icon-sm" aria-label="Dispensar aviso" onClick={onDismiss}><X /></Button>
          </p>
        )}
      </div>
    </div>
  );
}
