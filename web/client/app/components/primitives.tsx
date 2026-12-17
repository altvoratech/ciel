import { useEffect, useId, useState } from "react";
import { Brain, Check, ChevronDown, ChevronRight, Copy, X } from "lucide-react";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

// Um ícone discreto. O nome acessível muda com o resultado, e uma região
// educada anuncia "Copiado" ou a falha sem criar outro role=status.
export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback, text]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("Copiado");
    } catch {
      setFeedback("Falhou ao copiar");
    }
  }

  const Icon = feedback === "Copiado" ? Check : feedback ? X : Copy;
  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={feedback || label} data-feedback={feedback || undefined}
        className={cn(feedback === "Copiado" && "text-success", feedback && feedback !== "Copiado" && "text-danger", className)} onClick={copy}>
        <Icon />
      </Button>
      <span aria-live="polite" className="sr-only">{feedback}</span>
    </>
  );
}

function countLabel(count: number) {
  return `${count} ${count === 1 ? "linha" : "linhas"}`;
}

// Como no export do Pi: o raciocínio fica separado da resposta e começa recolhido.
export function ThinkingBlock({ text }: { text: string }) {
  return (
    <details className="thinking group my-2 rounded-md border border-accent/20 bg-accent/[0.04]">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-xs text-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 group-open:rotate-90" />
        <Brain aria-hidden className="size-3.5" />
        <span>Raciocínio</span> · {countLabel(text.split("\n").length)}
      </summary>
      <p className="plain max-h-72 overflow-y-auto whitespace-pre-wrap border-t border-accent/15 px-3 py-2 font-mono text-xs leading-relaxed text-muted-foreground italic">{text}</p>
    </details>
  );
}

// Blocos curtos ficam abertos. Acima de 12 linhas, mostra prévia de 8 e permite
// expandir; sem escolha manual, um bloco que cresce no streaming segue a regra.
export function CollapsibleCode({ text, language }: { text: string; language: string }) {
  const id = useId();
  const lines = text.split("\n");
  const long = lines.length > 12;
  const [choice, setChoice] = useState<boolean | null>(null);
  const expanded = !long || (choice ?? false);
  const label = language || "código";
  const pre = "overflow-x-auto px-3.5 py-3 font-mono text-[13px] leading-relaxed text-[#c7f9ff]";
  return (
    <div className="code my-3 overflow-hidden rounded-md border border-border-strong bg-[#03070f]">
      <div className="code-bar flex items-center gap-2 border-b border-border bg-muted/60 py-1 pl-3 pr-1">
        <span className="font-mono text-[11px] font-medium text-accent">{label}</span>
        <span className="text-[11px] text-subtle">{countLabel(lines.length)}</span>
        <span className="ml-auto flex items-center gap-0.5">
          {long && (
            <Button variant="ghost" size="xs" aria-controls={id} aria-expanded={expanded}
              aria-label={`${expanded ? "Recolher" : "Expandir"} ${label} · ${countLabel(lines.length)}`} onClick={() => setChoice(!expanded)}>
              {expanded ? <ChevronDown /> : <ChevronRight />}{expanded ? "Recolher" : "Expandir"}
            </Button>
          )}
          <CopyButton text={text} label="Copiar código" />
        </span>
      </div>
      <pre id={id} hidden={!expanded} tabIndex={0} aria-label={`Código ${language}`} className={pre}><code>{expanded ? text : null}</code></pre>
      {!expanded && (
        <pre tabIndex={0} aria-label="Prévia das primeiras 8 linhas" className={cn(pre, "max-h-60 text-[#c7f9ff]/80")}>
          <code>{lines.slice(0, 8).join("\n")}</code>
        </pre>
      )}
    </div>
  );
}
