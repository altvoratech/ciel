Exemplo: para comparar como vários componentes usam uma propriedade, o script pode devolver só caminhos, linhas e trechos relevantes. Com `await Promise.allSettled(...)`, leituras independentes podem prosseguir mesmo se uma falhar. Indique quais falharam ou ficaram incompletas para não confundir falta de evidência com ausência de uso.

Use as assinaturas conhecidas. Para descobrir ferramentas de um servidor MCP disponível, consulte `return await api("<namespace>")`. Ferramentas exclusivas de chamada direta não podem ser usadas no script.
