import { useLayoutEffect, useRef, useState } from "react";
import type { ViewModel } from "../core/view-model.ts";
import type { History } from "./api.ts";

export function nearEnd(el: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 48;
}

export function useTranscriptScroll(chatId: string | null, view: ViewModel, history: History | null, pending: string | null) {
  const viewport = useRef<HTMLElement>(null);
  const following = useRef(true);
  const lastFollowTop = useRef(0);
  const [unread, setUnread] = useState(false);

  useLayoutEffect(() => {
    following.current = true;
    lastFollowTop.current = 0;
    setUnread(false);
  }, [chatId]);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    // Um delta pode chegar depois da rolagem do leitor, antes do evento scroll
    // do próximo frame. Não sobrescreva a nova posição nesse intervalo.
    if (el.scrollTop < lastFollowTop.current && !nearEnd(el)) following.current = false;
    if (following.current) {
      el.scrollTop = el.scrollHeight;
      lastFollowTop.current = el.scrollTop;
    } else if (!nearEnd(el)) setUnread(true);
  }, [view.messages, view.tools, view.turn, pending, history]);

  function onScroll() {
    const el = viewport.current;
    if (!el) return;
    following.current = nearEnd(el);
    if (!following.current) return;
    setUnread(false);
    // Conteúdo que encolhe entre dois renders puxa a rolagem para cima sem o
    // leitor rolar; no fim, essa é a nova referência, não uma pausa.
    lastFollowTop.current = el.scrollTop;
  }

  function resume(smooth = false) {
    following.current = true;
    setUnread(false);
    const el = viewport.current;
    if (!el) return;
    lastFollowTop.current = 0;
    if (smooth && window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else el.scrollTop = el.scrollHeight;
  }

  return { viewport, onScroll, unread, resume };
}
