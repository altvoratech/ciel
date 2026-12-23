# Orientar, decidir e executar

Exemplo: o modelo pede uma edição fora do projeto.

1. A sessão restringe ferramentas pelo modo. Análise e Planejamento não anunciam escrita. O [Guardian](../../packages/coding-agent/src/core/governance/guardian.ts) usa sinais do trabalho para orientar a próxima inferência. Uma orientação não é autorização.
2. A [ponte TypeScript](../../packages/coding-agent/src/core/governance/governance.ts) envia a chamada e o contexto do ramo ao [avaliador Go](../../go/internal/approval/gate.go). A [política](../../go/internal/policy/policy.go) classifica a operação real. Uma recusa aplicável tem precedência. Quando a revisão humana é necessária, ausência de interface não equivale a consentimento.
3. Se o único risco elegível for sair do projeto, o avaliador pode oferecer o diretório canônico de um `write` ou `edit` nativo em Implementação, com sessão persistida. Não cobre Bash, MCP nem remoções. Reutilizar exige nova avaliação, referência ancestral e registro privado válido; prefixo textual do caminho não basta.
4. Só após autorização o executor realiza a ação. O resultado imediato pode explicar o bloqueio ao modelo. Os eventos de decisão distinguem aprovação única, concessão, reutilização e revogação. O usuário consulta `/ciel permissoes` e pode revogar por ID ou todas.

O registro em `approvals.sqlite` não é o índice de histórico. Revogar invalida o registro também para descendentes que dependiam dele. O JSONL sozinho não concede autoridade. Veja [segurança](../../.github/SECURITY.md), [formato](../../contracts/README.md#governança-e-aprovações) e [testes de diretório](../../go/internal/approval/directory_test.go).
