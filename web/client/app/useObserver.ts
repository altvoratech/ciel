import { useEffect, useState } from "react";
import { decodeFrame } from "../core/sse.ts";
import { initialClient, reduceFrame } from "../core/view-model.ts";

export type Connection = "off" | "connecting" | "open";

// Canal observador: GET /events?live=1. Não conta como aprovador. Ao reconectar,
// o EventSource recebe outro snapshot, que substitui o estado em vez de duplicar.
export function useObserver(chatId: string | null, enabled: boolean) {
  const [client, setClient] = useState(() => initialClient("observer", chatId));
  const [connection, setConnection] = useState<Connection>("off");

  useEffect(() => {
    setClient(initialClient("observer", chatId));
    if (!chatId || !enabled) { setConnection("off"); return; }
    const source = new EventSource(`/events?chat=${encodeURIComponent(chatId)}&live=1`);
    setConnection("connecting");
    source.onopen = () => setConnection("open");
    source.onerror = () => setConnection(source.readyState === 2 ? "off" : "connecting");
    source.onmessage = ({ data }) => {
      let frame;
      try { frame = decodeFrame("message", data); }
      catch { return; } // payload fora do contrato não derruba o painel
      if (frame) setClient(current => reduceFrame(current, frame));
      setConnection("open");
    };
    return () => source.close();
  }, [chatId, enabled]);

  return { view: client.view, connection };
}
