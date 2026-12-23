# Catálogo de capacidades do Ciel

Referência do checkout, não do perfil pessoal. Uma implementação compilada não implica ferramenta registrada. Registro não implica seleção e seleção não supera modo, confiança ou política. O [SDK](../../packages/coding-agent/src/core/sdk.ts) parte de `defaultTools` ou dos [padrões](../../packages/coding-agent/src/core/settings/settings-defaults.ts) (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) e aplica modificadores. Uma lista apenas com `+nome` e `-nome` ajusta a seleção; nomes sem prefixo definem uma lista explícita. Confira as declarações recebidas pelo provedor, não o relato do modelo.

## Histórico e métricas como ferramentas

**Experimental, desativado sem a variável.** A CLI Go já oferece `ciel history` e `ciel metrics`. Para que o agente consulte o índice local diretamente, após o [primeiro build](../testes.md#preparar-o-checkout):

```sh
bin/ciel-readers --manifest
CIEL_GO_READERS=1 bin/ciel
```

Com a variável exportada no shell, use `ciel` ou `ciel --continue`. Reinicie ao mudar o ambiente. Sem `--session` explícito, a CLI normalmente persiste a conversa; `--no-session` não registra leitores. Com a seleção padrão e `read`, os dois entram automaticamente nos três modos. `--tools -ciel_metrics` exclui só as métricas; listas exatas, `--no-tools` e exclusões em `defaultTools` continuam valendo. Ao retomar, leitores nunca mencionados no ramo podem entrar; remoções anteriores não são desfeitas por `/reload`.

- [Carregador TS](../../packages/coding-agent/src/core/tools/ciel-readers.ts): consulta síncrona por sessão, não na importação (limite de 5 s). Se o binário estiver ausente ou o manifesto for inválido, a CLI avisa em `stderr` e continua sem os dois leitores. Confira `npm run build:offline` e reinicie.
- [Binário Go](../../go/cmd/ciel-readers/main.go): `ciel_history` retorna metadados recentes do projeto, padrão 5, limite de 1 a 50. Passe um `sessionId` retornado para `ciel_metrics`; ele agrega **todos os ramos** da sessão. Para um ramo específico use a CLI com `--branch`.
- [Ensaio local](../../scripts/ciel-readers.mjs): execute `node scripts/ciel-readers.mjs` na raiz. Usa perfil temporário, modelo de loopback e comparação entre seleção automática, `--tools` e `defaultTools`. Confirma os dois nomes em Análise sem Bash e escrita, e verifica que o texto privado de controle não aparece nos resultados. Metadados ainda podem ser sensíveis. Com tmux disponível, `--tui` acrescenta o terminal.

## Ferramentas e serviços

Testes TypeScript abaixo são relativos a `packages/coding-agent/test/`. Para prepará-los veja [TESTING](../testes.md).

| Capacidade e estado | Ativação ou condição | Como conferir |
|---|---|---|
| CodeMode, padrão de Implementação | `--tools -codemode` remove; Análise e Planejamento usam `ciel_consulta` de leitura quando disponível | `suite/agent-session-modes.test.ts`; desligar só o complemento do prompt não remove a ferramenta. |
| Project Map, integrado | `ciel_map` consulta índice sob demanda, requer binários de `npm run build:native` | Consultar símbolo e consumidores, seguir `nextOffset`; `npm run test:contract`. |
| Skills, integrado | Índice de nomes e descrições por padrão; `ciel_skill_search` localiza os arquivos | `suite/agent-session-modes.test.ts`; localizar não prova leitura. |
| MCP, configurável | Servidores configurados e permitidos; descoberta via CodeMode ou `tool_search` conforme seleção | `suite/agent-session-mcp.test.ts`. Não é autorização universal. |
| `ask_question` e [`tasklist`](../../packages/coding-agent/src/core/tools/tasklist.ts), integradas à sessão | Seleção padrão com diálogo. Sem interface, só `tasklist` por seleção explícita. `add`, `update`, `clear` e a substituição em lote usam o [mesmo motor](../../go/internal/tasklist/tasklist.go). | `suite/agent-session-modes.test.ts` e [teste do painel](../../packages/coding-agent/test/suite/tasklist-panel.test.ts); conferir `/tarefas` ao retomar o ramo. |
| [`question`](../../packages/coding-agent/src/core/tools/question.ts), extensão embutida | [Registro](../../packages/coding-agent/src/extensions/index.ts) por `registerTool`. As [configurações](../../packages/coding-agent/docs/settings.md) aceitam `-builtin:question`. | No terminal, conferir `/tools` em Implementação. |
| Delegação, opcional | `--tools +ciel_delegate` para investigação ou `--tools +subagent` em Implementação | [Limites distintos](../ciel.md#delegação); `suite/native-subagent.test.ts`. |
| Guardian, integrado | Sinais no contexto; política Go independente | `suite/agent-session-guardian.test.ts` e `suite/agent-session-governance.test.ts`. |
| Executor Rust, experimental | Node padrão; `CIEL_EXECUTOR=rust` ou lista, binários locais necessários | `npm run test:contract`; não ativa ferramentas excluídas. |
| Operação privilegiada, opcional | `--tools +secure_sudo`, terminal local, projeto confiável e [autenticação externa](../../.github/SECURITY.md#operações-privilegiadas) | Conferir restrições em `src/core/session/agent-session.ts` do pacote, sem executar ação privilegiada. |
| Inventário Git, local | `/ciel mudancas`, projeto confiável, Implementação ociosa, Bash ativo e executor nativo | `suite/agent-session-executor.test.ts`. |
| Notas Go, explícitas | `ciel prompt --memory <chave> "pedido"`, nota existente | `scripts/ciel-smoke.mjs` na raiz; não é leitor automático do modelo. |
| Trace e payload | Trace de sessão persistida; payload só com `CIEL_TRACE_PAYLOAD=1` | [Observabilidade](observabilidade.md); `run-trace.test.ts`. |
| Webchat, pausado | Servidor local separado, não iniciado pelo terminal | [Restrições](../../.github/SECURITY.md#servidor-local); testes Go em `go/internal/server`. |

Para proteção de caminhos e opções Git, consulte a [arquitetura](../ciel.md). Para histórico da seleção dos leitores, veja a [decisão 003](../decisoes/003-leitores-go.md).
