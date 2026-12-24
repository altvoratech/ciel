# Orientar, decidir e executar

Exemplo: o modelo pede uma edição fora do projeto.

1. A sessão restringe ferramentas pelo modo. Análise e Planejamento não anunciam escrita. O [Guardian](../../packages/coding-agent/src/core/governance/guardian.ts) usa sinais do trabalho para orientar a próxima inferência. Uma orientação não é autorização.
2. A [ponte TypeScript](../../packages/coding-agent/src/core/governance/governance.ts) envia a chamada e o contexto do ramo ao [avaliador Go](../../go/internal/approval/gate.go). A [política](../../go/internal/policy/policy.go) classifica a operação real. Uma recusa aplicável tem precedência. Quando a revisão humana é necessária, ausência de interface não equivale a consentimento.
3. Se o único risco elegível for sair do projeto, o avaliador pode oferecer o diretório canônico de um `write` ou `edit` nativo em Implementação, com sessão persistida. Não cobre Bash, MCP nem remoções. Reutilizar exige nova avaliação, referência ancestral e registro privado válido; prefixo textual do caminho não basta.
4. Só após autorização o executor realiza a ação. O resultado imediato pode explicar o bloqueio ao modelo. Os eventos de decisão distinguem aprovação única, concessão, reutilização e revogação. O usuário consulta `/permissions` e pode revogar por ID ou todas.

## Avisos durante a conversa

Os avisos do Guardian e os resumos de tarefas entram no fim do contexto como mensagens internas ocultas, não como revisões do prompt inicial. Assim a mudança de um aviso não invalida o prefixo do histórico em provedores que consolidam mensagens de sistema. A ferramenta de tarefas continua sendo a fonte do estado do ramo. Os avisos não alteram o modo nem concedem permissão.

O Guardian examina apenas as entradas novas do ramo. Os critérios de [análise local](../testes.md#análise-local-de-sessões-e-ferramentas) usados na conversa rodam em TypeScript, sem chamar os scripts, reler o JSONL ou consultar outro modelo. Os avisos orientam a próxima resposta, sem bloquear nem repetir a operação.

- **Leitura.** Nas [16 leituras diretas recentes](../../packages/coding-agent/src/core/governance/read-coverage.ts), duas releituras seguidas do mesmo arquivo sem linhas novas geram um aviso. Por exemplo, depois de receber 1–500, reler 100–300 e 200–400 não acrescenta informação. Paginação e sobreposição com linhas novas contam como avanço. O cálculo usa o texto entregue, não o limite pedido. Uma linha diferente, um `edit` ou `write` invalidam a cobertura do arquivo, inclusive em caso de falha. O CodeMode não registra quais linhas internas chegaram ao modelo; suas leituras não contam como cobertura.
- **Caminho ausente.** Para um caminho relativo dentro da raiz Git, o Guardian sugere uma busca por vez com `ciel_map` (`files`) ou `find`, conforme as ferramentas declaradas. A lista de leitores inclui o mapa quando declarado. Caminhos externos, absolutos ou ambíguos, inclusive sem raiz conhecida, recebem o aviso de conferir o projeto. Cada aviso aparece no máximo uma vez por pedido ou desde a última compactação, inclusive em chamadas aninhadas.
- **Busca.** Duas consultas seguidas que repetem consultas anteriores com os mesmos resultados nas últimas oito buscas diretas, como A, B, A, B, geram um aviso. O Guardian compara a ferramenta e os argumentos, exceto a descrição `i`. Mudar de página, refinar a consulta ou obter outro resultado interrompe a contagem. Uma leitura encerra a sequência de buscas. Uma busca sem leitura não é, por si só, um erro.
- **Edição.** O aviso distingue texto ausente, alvo ambíguo, regiões sobrepostas, argumentos inválidos, conteúdo idêntico e arquivo ausente. Uma nova falha de correspondência no mesmo arquivo mantém o aviso de repetição até uma edição ou escrita bem-sucedida.

Um novo pedido ou uma compactação reinicia o acompanhamento. Os avisos de releitura e de ciclo de buscas aparecem no máximo uma vez por período. Não incluem trechos dos arquivos, consultas ou saídas de ferramentas. Os [testes de sessão](../../packages/coding-agent/test/suite/agent-session-guardian.test.ts) conferem os avisos que chegam ao modelo.

## Bash: prevenção e diagnóstico

Antes da execução, a [ferramenta Bash](../../packages/coding-agent/src/core/tools/bash.ts) orienta a usar caminhos literais em `git -C` e nas saídas, criar um diretório em outra chamada antes de entrar nele e separar operações Git com aprovação individual. O [avaliador Go](../../go/internal/policy/shell.go) inspeciona a chamada inteira antes de executar qualquer etapa: em `mkdir novo && cd novo && echo ok > resultado`, `novo` ainda não existe durante a inspeção. O teste literal `[ -f arquivo ]` equivale a `test -f arquivo`; a exceção não libera executáveis dinâmicos, redirecionamentos ou comandos aninhados.

Se a política pede reformulação, o Guardian usa a primeira regra da decisão `ciel-decisao` da chamada. Cada motivo recebe no máximo um aviso por pedido ou desde a última compactação. Um destino de escrita não verificável não suprime o aviso de duas publicações Git na mesma chamada. Uma proibição continua tendo precedência. O Guardian nunca reexecuta a operação.

Para comandos executados, o [diagnóstico](../../packages/coding-agent/src/core/governance/bash-diagnostics.ts) distingue caminho ausente, saída 127, erro de uso e verificações do projeto. Uma busca simples com `rg` ou `grep` que termina com código 1 sem saída conta como busca vazia, não como falha consecutiva. O resultado original, inclusive `isError` e o código de saída, permanece intacto. Em `rg 'a|b'`, o `|` faz parte da expressão de busca. Em `rg a | outro`, o código pode vir do segundo comando, por isso o Guardian não conclui que a busca foi vazia. O CodeMode só fornece ao Guardian o erro aninhado registrado, que pode estar truncado.

## Registro de aprovações

O registro em `approvals.sqlite` não é o índice de histórico. Revogar invalida o registro também para descendentes que dependiam dele. O JSONL sozinho não concede autoridade. Veja [segurança](../../.github/SECURITY.md), [formato](../../contracts/README.md#governança-e-aprovações) e [testes de diretório](../../go/internal/approval/directory_test.go).
