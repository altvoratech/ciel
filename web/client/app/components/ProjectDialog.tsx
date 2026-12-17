import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FolderPlus } from "lucide-react";
import { Button } from "./ui/button.tsx";

type Props = {
  open: boolean;
  defaultCwd: string;
  recent: readonly string[];
  onCreate: (cwd: string) => Promise<void>;
  onClose: () => void;
};

// A pasta define onde `write`/`edit` atuam; a validação final é do servidor.
export function ProjectDialog({ open, defaultCwd, recent, onCreate, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [cwd, setCwd] = useState(defaultCwd);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      setCwd(defaultCwd);
      setError(null);
      el.showModal();
      input.current?.focus();
    } else if (!open && el.open) el.close();
  }, [open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onCreate(cwd.trim());
      dialog.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="project-title" onClose={onClose}
      className="project-dialog m-auto w-[min(34rem,94vw)] rounded-lg border border-primary/50 bg-elevated p-5 text-foreground shadow-[0_0_0_1px_rgb(34_211_238/.2),0_0_28px_rgb(34_211_238/.12)] backdrop:bg-[#02040a]/80">
      <form onSubmit={submit} className="flex flex-col gap-1.5">
        <h1 id="project-title" className="mb-2 flex items-center gap-2 text-base font-semibold text-primary">
          <FolderPlus aria-hidden className="size-5" />Nova conversa
        </h1>
        <label htmlFor="project-cwd" className="text-sm font-medium">Pasta do projeto (caminho absoluto)</label>
        <input ref={input} id="project-cwd" name="cwd" required pattern="/.*" autoComplete="off" spellCheck={false}
          list="project-recent" value={cwd} onChange={e => { setCwd(e.target.value); setError(null); }}
          aria-invalid={error ? true : undefined} aria-describedby="project-hint project-error"
          className="h-9 rounded-md border border-border-strong bg-surface px-3 font-mono text-sm transition-colors hover:border-primary/70 aria-[invalid=true]:border-danger user-invalid:border-danger" />
        <datalist id="project-recent">{recent.map(path => <option key={path} value={path} />)}</datalist>
        <p id="project-hint" className="hint text-xs text-muted-foreground">As ferramentas leem e escrevem dentro desta pasta.</p>
        <p id="project-error" className="field-error min-h-5 text-sm font-medium text-danger">{error}</p>
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => dialog.current?.close()}>Cancelar</Button>
          <Button type="submit" disabled={busy}>Criar conversa</Button>
        </div>
      </form>
    </dialog>
  );
}
