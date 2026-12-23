# Escolher a evidência

- Para saber se houve inferência: compare pedidos na [telemetria](../../packages/coding-agent/src/core/diagnostics/run-trace.ts) e eventos. Uma mensagem de status local não é uma requisição.
- Para custo e ferramentas: `ciel metrics` agrega a sessão. `--branch <entrada>` restringe aos ancestrais. Não somar novamente o agregado de uma delegação e cada filho.
- Para investigar latência: `/ciel trace` e o arquivo lateral `.trace.ndjson` de sessões persistidas. A escrita é assíncrona; em testes, aguarde `flushRunTrace()` antes de remover o perfil.
- Para investigar o contexto: `CIEL_TRACE_PAYLOAD=1` acrescenta `.payload.ndjson`. Pode conter mensagens, instruções, dados privados e resultados. Não publicar nem indexar. Não reconstrói requisições anteriores.
- Para compartilhar: confira o recorte. [Exportação JSONL](../../packages/coding-agent/src/core/session/session-export.ts) percorre o ramo; [HTML da sessão](../../packages/coding-agent/src/core/export-html/index.ts) inclui entradas da árvore e folha selecionada. [Digest Go](../../go/internal/digest/render.go) seleciona um ramo. A presença de um relatório sanitizado não torna o arquivo completo público.

Validação: [testes de trace](../../packages/coding-agent/test/run-trace.test.ts) e [contrato de histórico](../../contracts/README.md#histórico-local).
