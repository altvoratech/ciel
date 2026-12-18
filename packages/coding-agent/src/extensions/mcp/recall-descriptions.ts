// Match the complete server text so a revised contract always reaches the model verbatim.
export const recallDescriptions = new Map([
	[
		"Lista coleções com as quantidades de documentos, changelogs e trechos.",
		"List collections and the number of documents, changelogs and chunks in each.",
	],
	[
		"Abre o trecho citado por recall_docs_search.",
		"Read a cited chunk by passing its chunk_id from recall_docs_search.",
	],
	[
		`Indexa texto UTF-8 (até 2 MiB) em documentos. Envie conteúdo, não caminho do host.

    Corte local por seção e embedding BGE local. Mesma coleção + nome + conteúdo
    é idempotente. Para substituir conteúdo diferente, use replace=true.
    Para históricos, use a coleção do projeto e o nome relativo (ex.: docs/CHANGELOG.md).`,
		"Index up to 2 MiB of UTF-8 text. Send content, not a host path. Sections and BGE embeddings are processed locally. Repeating the same collection, filename and content is idempotent. Use replace=true to replace different content. For changelogs use the project collection and a relative filename such as docs/CHANGELOG.md.",
	],
	[
		`Busca na documentação indexada: vetor + texto numa
    consulta só, fundidos por RRF.

    Use termos da fonte e nomes exatos de APIs, funções e opções (ex.:
    "toSignal initialValue", "data-ui escopo autorizado"). O modelo vetorial
    favorece inglês. Se encontrar o documento mas não a passagem que responde
    à pergunta, refine os termos. Cite \`source\` e \`section\` dos trechos usados.

    Args:
        query: termos da consulta.
        collection: restringe a uma coleção (ex.: "angular"); omita para todas.
        limit: quantos trechos devolver (1-20).
        index: opcional, mantido para clientes que enviam "documentos".
        changelog_only: true busca só em CHANGELOGs, inclusive datas e versões nos títulos.
            Use collection para um projeto ou omita para pesquisar em todos.

    Retorna JSON {query, collection, terms, results}. Em cada resultado,
    \`vec_rank\`/\`text_rank\` são a posição nos ramos vetorial e textual (null =
    não apareceu nele) e \`cosine\` a similaridade com a consulta.`,
		"Search indexed documents using vector and text search combined by reciprocal rank fusion. Use source terms and exact API, function and option names. English queries work best for vector search. Refine the query if the passage is missing. Cite source and section. Specify collection to narrow the search, limit for 1–20 chunks and changelog_only=true for changelogs including heading dates and versions. The optional index is documentos. Returns query, collection, terms and results with vec_rank and text_rank (null if absent) and cosine similarity.",
	],
]);
