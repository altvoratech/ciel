import { useCallback, useEffect, useReducer, useRef } from "react";
import { createSseParser } from "../core/sse.ts";
import type { Frame } from "../core/sse.ts";
import { finishStream, initialClient, reduceFrame } from "../core/view-model.ts";
import type { ClientState } from "../core/view-model.ts";
import { api, HttpError } from "./api.ts";
import type { Decision, History } from "./api.ts";

type State = { client: ClientState; history: History | null; pending: string | null; busy: boolean; notice: string | null };
type Action =
  | { type: "reset"; chatId: string | null }
  | { type: "history"; history: History }
  | { type: "start"; text: string }
  | { type: "frame"; frame: Frame }
  | { type: "finish"; notice?: string }
  | { type: "notice"; notice: string | null };

const init = (chatId: string | null): State =>
  ({ client: initialClient("author", chatId), history: null, pending: null, busy: false, notice: null });

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "reset": return init(action.chatId);
    case "history":
      return action.history.chatId === state.client.view.chat ? { ...state, history: action.history } : state;
    case "start": return { ...state, busy: true, pending: action.text, notice: null };
    case "frame":
      return { ...state, client: reduceFrame(state.client, action.frame), pending: action.frame.kind === "event" ? null : state.pending };
    case "finish":
      // EOF sem turn_end vira `sem_desfecho`; nunca uma decisão do usuário.
      return { ...state, client: finishStream(state.client), busy: false, pending: null, notice: action.notice ?? state.notice };
    case "notice": return { ...state, notice: action.notice };
  }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

// Canal do autor: POST /chat lido com o parser do núcleo e reduzido pelo mesmo reducer dos testes.
export function useChat(chatId: string | null) {
  const [state, dispatch] = useReducer(reducer, chatId, init);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    dispatch({ type: "reset", chatId });
    if (!chatId) return;
    let active = true;
    api.history(chatId).then(
      history => { if (active) dispatch({ type: "history", history }); },
      error => { if (active) dispatch({ type: "notice", notice: `Não foi possível carregar o histórico: ${message(error)}` }); },
    );
    return () => { active = false; controller.current?.abort(); };
  }, [chatId]);

  // Devolve false quando o servidor recusou antes do stream: o texto volta ao composer.
  const send = useCallback(async (text: string): Promise<boolean> => {
    if (!chatId) return false;
    const ctrl = new AbortController();
    controller.current = ctrl;
    dispatch({ type: "start", text });
    let accepted = false;
    try {
      const body = await api.startTurn(chatId, text, ctrl.signal);
      accepted = true;
      const parser = createSseParser();
      const reader = body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const frame of parser.push(value)) dispatch({ type: "frame", frame });
      }
      for (const frame of parser.finish()) dispatch({ type: "frame", frame });
      dispatch({ type: "finish" });
    } catch (error) {
      const aborted = ctrl.signal.aborted;
      dispatch({ type: "finish", notice: aborted ? undefined : error instanceof HttpError ? error.message : `Falha no stream: ${message(error)}` });
    } finally {
      if (controller.current === ctrl) controller.current = null;
    }
    return accepted;
  }, [chatId]);

  // O servidor cancela aprovações pendentes com `by: abort` e encerra o turno.
  const stop = useCallback(async () => {
    if (!chatId) return;
    try { await api.abort(chatId); }
    catch (error) {
      controller.current?.abort();
      dispatch({ type: "notice", notice: `Não foi possível interromper pelo servidor: ${message(error)}` });
    }
  }, [chatId]);

  const approve = useCallback(async (id: string, decision: Decision) => {
    if (!chatId) return;
    try { await api.approve(chatId, id, decision); }
    catch (error) {
      const text = error instanceof HttpError && error.status === 404 ? "Esta aprovação já foi resolvida ou expirou." : message(error);
      dispatch({ type: "notice", notice: text });
    }
  }, [chatId]);

  const notice = useCallback((text: string | null) => dispatch({ type: "notice", notice: text }), []);

  return { view: state.client.view, history: state.history, pending: state.pending, busy: state.busy,
    notice: state.notice, send, stop, approve, setNotice: notice };
}
