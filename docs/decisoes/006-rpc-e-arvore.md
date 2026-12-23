# ADR-006 — Uma árvore e clientes RPC

**Estado:** Adotada. Registro retrospectivo em `a79eba956`.

## Problema e alternativa

Clientes separados precisam de respostas correlacionadas sem abrir um servidor HTTP obrigatório ou gravar o mesmo histórico em paralelo. O Pi já oferece RPC e sessão em árvore.

## Escolha e consequência

Usar JSONL de controle entre Go e TS e JSONL de persistência sob o dono da sessão. São fluxos diferentes. O índice deriva dos arquivos; o daemon Rust usa outro protocolo. Não substituir o cliente existente por um SDK de referência.

**Evidência:** [Critérios](../roteiro.md#critérios-de-evolução), [cliente](../../go/internal/rpc/client.go), [protocolos](../arquitetura/protocolos.md).

## Verificação e limite

Rodar `go -C go test -race -count=1 ./internal/rpc ./internal/history`. Conferir respostas fora de ordem, abort e reabertura. Não repetir escrita de resultado incerto.
