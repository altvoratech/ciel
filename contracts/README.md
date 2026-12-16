# Contratos do Ciel

## Estado da sessão

`ciel state` inicia o [RPC JSONL](../packages/coding-agent/docs/rpc.md) do
checkout com `--no-extensions --no-session`. `state --continue` substitui
`--no-session` por `--continue`. A CLI envia `{"id":"1","type":"get_state"}`
seguido de LF e fecha a entrada após a resposta. O cliente Go também pode
consultar a sessão durante um turno.

O cliente aceita LF e CRLF, ignora eventos e respostas de outros IDs e exige
`command: "get_state"`, `success: true` e `data.sessionId` não vazio. A saída é
um objeto JSON com `sessionId`, `messageCount` e, quando disponíveis,
`sessionFile` e `model.{provider,id}`. Erros vão para stderr com saída não zero.
Veja o [fluxo de teste](../testdata/rpc/state.jsonl).

## Turnos em uma sessão RPC

`ciel prompt` inicia um único processo com `--no-extensions` para todas as
mensagens da invocação. Cada comando recebe um ID único naquele processo.
O cliente confere ID e nome da resposta. Eventos não identificam o comando;
por isso um segundo prompt simultâneo na mesma sessão retorna `ErrBusy`.
Consultas de estado e `abort` podem ocorrer durante o turno.

- `handled` completa o pedido sem exigir um evento final. `started` e `queued`
  exigem o aceite e `agent_settled`, em qualquer ordem. `agent_end` pode
  anteceder uma nova tentativa ou compactação.
- Em texto, a CLI mostra os blocos de texto da última mensagem completa do
  assistente por turno. Com `--json`, escreve os [eventos do runtime](../packages/coding-agent/docs/json.md)
  em ordem, sem respostas de controle. Diagnósticos ficam em stderr.
- Recusa do prompt, erro final do provedor, resposta truncada ou perda de
  conexão encerram a sequência com erro. Não há reenvio automático pelo Go.
- Cancelamento envia `abort` e espera a confirmação e o fim do turno por até
  dois segundos. Sem confirmação, descarta-se a conexão para impedir que um
  evento atrasado finalize outro turno. Ao fechar, o cliente envia EOF e
  aguarda até dois segundos antes de encerrar à força um processo travado.

## Servidor local

`ciel-server` escuta em `127.0.0.1` e imprime a URL na primeira linha.
`GET /healthz` retorna HTTP 200 e `{"status":"ok"}`. Indica que o servidor
está atendendo; não inicia o runtime nem consulta provedores.

## Leitura pelo daemon

O [protocolo binário](../packages/env/docs/protocol.md) possui semântica própria
para `scanLines`: a contagem descarta o BOM inicial. Para reproduzir a CLI,
o teste de conformidade usa `open`, `pread` e `close` na mesma conexão e passa
os bytes à ferramenta `read`. Compara o resultado completo, incluindo o aviso
de truncamento, com a leitura local.
