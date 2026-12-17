import { useCallback, useEffect, useMemo, useState } from "react";
import { api, isChatId } from "./api.ts";
import type { Catalog, ChatSummary, Decision, Mode } from "./api.ts";
import type { Envelope } from "../core/sse.ts";
import { useChat } from "./useChat.ts";
import { useTranscriptScroll } from "./useTranscriptScroll.ts";
import { useObserver } from "./useObserver.ts";
import { ApprovalDialog } from "./components/ApprovalDialog.tsx";
import { Composer } from "./components/Composer.tsx";
import { LogPanel } from "./components/LogPanel.tsx";
import { ModelSelect } from "./components/ModelSelect.tsx";
import { ModeSelect } from "./components/ModeSelect.tsx";
import { ProjectDialog } from "./components/ProjectDialog.tsx";
import { StatusLine } from "./components/StatusLine.tsx";
import { Transcript } from "./components/Transcript.tsx";
import { Button } from "./components/ui/button.tsx";
import { NativeSelect } from "./components/ui/native-select.tsx";
import { cn } from "./lib/utils.ts";
import { ArrowDown, FolderOpen, PanelRight, Plus, Sparkles } from "lucide-react";

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function App() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [defaultCwd, setDefaultCwd] = useState("");
  const [chatId, setChatId] = useState<string | null>(() => {
    const stored = localStorage.getItem("ciel.chat");
    return isChatId(stored) ? stored : null;
  });
  const [logOpen, setLogOpen] = useState(() => localStorage.getItem("ciel.log") === "1");
  const [projectOpen, setProjectOpen] = useState(false);
  // Estático por padrão; o sistema (prefers-reduced-motion) continua sendo o limite no CSS.
  const [motion, setMotion] = useState(() => localStorage.getItem("ciel.motion") === "1");
  const [queued, setQueued] = useState<string | null>(null);
  const chat = useChat(chatId);
  const scroll = useTranscriptScroll(chatId, chat.view, chat.history, chat.pending);
  // O observador fica ligado com uma conversa aberta: alimenta o painel e revela
  // aprovações pedidas por outra aba. Ele não conta como interface aprovadora.
  const observer = useObserver(chatId, true);
  const [pending, setPending] = useState<Envelope<"approval_request">[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const { setNotice, send: sendTurn, approve } = chat;

  const refresh = useCallback(async () => {
    try {
      const result = await api.chats();
      setChats(result.chats);
      setDefaultCwd(result.defaultCwd);
      return result;
    } catch (error) {
      setNotice(`Não foi possível listar as conversas: ${errorText(error)}`);
    }
  }, [setNotice]);

  useEffect(() => {
    refresh().then(result => {
      if (!result) return;
      setChatId(current => current && result.chats.some(c => c.chatId === current) ? current : result.chats[0]?.chatId ?? null);
    });
  }, [refresh]);

  useEffect(() => {
    if (chatId) localStorage.setItem("ciel.chat", chatId);
    else localStorage.removeItem("ciel.chat");
  }, [chatId]);
  useEffect(() => { localStorage.setItem("ciel.log", logOpen ? "1" : "0"); }, [logOpen]);
  useEffect(() => {
    localStorage.setItem("ciel.motion", motion ? "1" : "0");
    document.documentElement.dataset.motion = motion ? "on" : "off";
  }, [motion]);

  const refreshPending = useCallback(async () => {
    if (!chatId) { setPending([]); return; }
    try { setPending((await api.pending(chatId)).pending.filter(p => p.chat === chatId)); }
    catch { /* a lista é complementar; o stream do autor continua sendo a fonte */ }
  }, [chatId]);

  // Consulta ao abrir a conversa e sempre que o observador vê pedido ou decisão.
  const approvalEvents = observer.view.log.filter(e => e.type === "approval_request" || e.type === "approval_decision").length;
  useEffect(() => { refreshPending(); }, [refreshPending, approvalEvents]);

  // Decisões já vistas por qualquer canal tiram o pedido da fila sem esperar a próxima consulta.
  const decided = useMemo(() => new Set([...chat.view.approvals, ...observer.view.approvals]
    .filter(a => a.decision).map(a => a.id)), [chat.view.approvals, observer.view.approvals]);
  const request = chat.view.approval?.chat === chatId ? chat.view.approval : pending.find(p => p.chat === chatId && !decided.has(p.id)) ?? null;

  const decide = useCallback(async (id: string, decision: Decision) => {
    await approve(id, decision);
    await refreshPending();
  }, [approve, refreshPending]);

  useEffect(() => {
    setCatalog(null);
    if (!chatId) return;
    let active = true;
    api.models(chatId).then(
      result => {
        if (!active) return;
        setCatalog(result);
        if (result.mode) setChats(items => items.map(item => item.chatId === chatId ? { ...item, mode: result.mode } : item));
      },
      error => { if (active) setNotice(`Não foi possível listar os modelos: ${errorText(error)}`); },
    );
    return () => { active = false; };
  }, [chatId, setNotice]);

  async function changeMode(next: Mode) {
    if (!chatId) return;
    try {
      const { mode } = await api.setMode(chatId, next);
      setChats(items => items.map(item => item.chatId === chatId ? { ...item, mode } : item));
    } catch (error) {
      setNotice(`Não foi possível trocar o modo: ${errorText(error)}`);
    }
  }

  async function changeModel(provider: string, id: string) {
    if (!chatId) return;
    try {
      const { model } = await api.setModel(chatId, provider, id);
      setCatalog(current => current && { ...current, current: model });
    } catch (error) {
      setNotice(`Não foi possível trocar o modelo: ${errorText(error)}`);
    }
  }

  const createChat = useCallback(async (cwd?: string) => {
    const { chatId: id } = await api.createChat(cwd);
    await refresh();
    setChatId(id);
  }, [refresh]);

  // Sem conversa: cria com a pasta padrão e envia depois que o hook trocar de chat.
  useEffect(() => {
    if (!queued || !chatId) return;
    setQueued(null);
    sendTurn(queued).finally(refresh);
  }, [queued, chatId, sendTurn, refresh]);

  async function send(text: string): Promise<boolean> {
    scroll.resume();
    if (!chatId) {
      try { await createChat(); setQueued(text); return true; }
      catch (error) { setNotice(`Não foi possível criar a conversa: ${errorText(error)}`); return false; }
    }
    const accepted = await sendTurn(text);
    refresh();
    return accepted;
  }

  const current = chats.find(c => c.chatId === chatId);
  const recent = [...new Set(chats.map(c => c.cwd))];
  const lost = Boolean(chat.history?.lost || chat.view.ready?.lost);

  return (
    // Com espaço, o painel fica ao lado da conversa em vez de cobrir o cabeçalho. Fica em
    // utilitários porque a camada `utilities` do Tailwind venceria uma regra de componente.
    <div className={cn("shell mx-auto flex h-dvh max-w-[880px] flex-col px-4",
      logOpen && "with-log min-[900px]:mr-[calc(min(460px,94vw)+.5rem)] min-[900px]:ml-[max(1rem,calc(50vw-440px-230px))]")}>
      <header className="top flex items-center gap-2 border-b border-border py-2.5">
        <h1 className="shrink-0 font-mono text-sm font-bold tracking-[0.2em] text-primary uppercase">
          <span aria-hidden className="text-accent">◢ </span>Ciel
        </h1>
        <label htmlFor="chat-select" className="sr-only">Conversa</label>
        <NativeSelect id="chat-select" wrapperClassName="min-w-0 flex-1" value={chatId ?? ""} disabled={chat.busy}
          onChange={e => setChatId(e.target.value || null)}>
          {!current && <option value="">{chats.length ? "Escolha uma conversa" : "Nenhuma conversa salva"}</option>}
          {chats.map(c => <option key={c.chatId} value={c.chatId}>{c.title || `Conversa ${c.chatId.slice(0, 8)}`}</option>)}
        </NativeSelect>
        <Button variant="outline" size="sm" disabled={chat.busy} onClick={() => setProjectOpen(true)}>
          <Plus /><span className="max-sm:sr-only">Nova conversa</span>
        </Button>
        <Button variant="outline" size="sm" aria-expanded={logOpen} aria-controls="log-panel" onClick={() => setLogOpen(open => !open)}>
          <PanelRight /><span className="max-sm:sr-only">Execução</span>
        </Button>
        <Button variant="ghost" size="icon" aria-pressed={motion} aria-label="Animações" onClick={() => setMotion(on => !on)}>
          <Sparkles />
        </Button>
      </header>
      <main ref={scroll.viewport} onScroll={scroll.onScroll} tabIndex={0} aria-label="Histórico da conversa"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <Transcript history={chat.history?.rows ?? []} view={chat.view} pending={chat.pending} lost={lost} />
      </main>
      <footer className="bottom relative pt-2 pb-3">
        {scroll.unread && (
          <Button variant="outline" size="sm" className="jump-end absolute right-0 bottom-full mb-2 bg-elevated"
            onClick={() => scroll.resume(motion && !chat.busy)}>
            <ArrowDown />Ir ao fim
          </Button>
        )}
        <StatusLine view={chat.view} busy={chat.busy} notice={chat.notice} onDismiss={() => setNotice(null)} />
        <Composer busy={chat.busy} onSend={send} onStop={chat.stop} toolbar={
          <>
            <ModeSelect mode={current?.mode ?? "build"} disabled={chat.busy || !chatId} onChange={changeMode} />
            <ModelSelect catalog={catalog} disabled={chat.busy || !chatId} onChange={changeModel} />
            <span className="project flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <FolderOpen aria-hidden className="size-4 shrink-0 text-subtle" />
              <span className="sr-only">Projeto:</span>
              <code className="max-w-[16rem] truncate font-mono" title={current?.cwd ?? defaultCwd}>{current?.cwd ?? defaultCwd}</code>
            </span>
          </>
        } />
      </footer>
      <LogPanel open={logOpen} onClose={() => setLogOpen(false)} chatId={chatId} view={observer.view} connection={observer.connection} />
      <ApprovalDialog request={request} onDecide={decide} />
      <ProjectDialog open={projectOpen} defaultCwd={defaultCwd} recent={recent} onCreate={createChat} onClose={() => setProjectOpen(false)} />
    </div>
  );
}
