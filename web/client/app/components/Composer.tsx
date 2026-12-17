import { useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { SendHorizontal, Square } from "lucide-react";
import { Button } from "./ui/button.tsx";

type Props = { busy: boolean; onSend: (text: string) => Promise<boolean>; onStop: () => void; toolbar?: ReactNode };

// Campo e controles da conversa num só bloco: o menu de modelo e o projeto
// ficam na barra inferior, junto de Enviar/Parar.
export function Composer({ busy, onSend, onStop, toolbar }: Props) {
  const [text, setText] = useState("");
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setText("");
    // Recusa antes do stream (409, 400…): devolve o texto sem apagar o que foi digitado depois.
    if (!(await onSend(value))) setText(current => current || value);
  }

  // Enter envia; Shift+Enter quebra linha; Enter que confirma composição do IME não envia.
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    form.current?.requestSubmit();
  }

  return (
    <form ref={form} onSubmit={submit} className="composer rounded-lg border border-border-strong bg-surface transition-colors focus-within:border-primary/70">
      <label htmlFor="prompt" className="sr-only">Mensagem</label>
      <textarea id="prompt" rows={2} value={text} onChange={e => setText(e.target.value)} onKeyDown={keyDown}
        placeholder="Pergunte algo…"
        className="field-sizing-content block max-h-60 min-h-14 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 placeholder:text-subtle focus-visible:outline-none" />
      <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
        {toolbar}
        <span className="ml-auto hidden text-[11px] text-subtle sm:inline">Enter envia · Shift+Enter quebra linha</span>
        {busy
          ? <Button variant="destructive" size="sm" onClick={onStop}><Square />Parar</Button>
          : <Button type="submit" size="sm" disabled={!text.trim()}><SendHorizontal />Enviar</Button>}
      </div>
    </form>
  );
}
