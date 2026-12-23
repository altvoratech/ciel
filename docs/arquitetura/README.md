# Arquitetura do Ciel

Para pesquisar ou registrar uma conclusão, siga a [ordem de consulta e revisão](../fontes.md).

Comece pelo [fluxo de execução](../ciel.md). Este índice separa responsabilidades para localizar o código antes de propor outra implementação.

- [Runtime Pi](runtime-pi.md): pedido, ferramentas e fronteira de estabilização.
- [Catálogo de capacidades](ferramentas-nativas.md): disponibilidade, seleção, dependências e validação.
- [Governança](governanca.md): orientação, autorização e revogação.
- [Sessões](sessoes-e-persistencia.md): árvore, cópias e dados recuperáveis.
- [Protocolos](protocolos.md): quem inicia o processo, quem decide e qual dado atravessa a fronteira.
- [Guardião de Documentação](../testes.md#guardião-de-documentação): [comando Go](../../go/cmd/ciel-docguard/main.go) que mantém raiz, links e documentos de acordo com o código.
- [Observabilidade](observabilidade.md): que evidência coletar e o que ela não prova.

Para operar, use o [guia](../uso.md). Para formatos, consulte os [contratos](../../contracts/README.md); para limites, [segurança](../../.github/SECURITY.md); para reproduzir, [testes](../testes.md). O [roteiro](../roteiro.md) separa entregas e pendências. Veja também [decisões](../decisoes/README.md), [investigações](../investigacoes/README.md) e [levantamento histórico](../auditoria-documental.md).
