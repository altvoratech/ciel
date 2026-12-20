# Execução: consolidação das variantes A/B

**Data:** 2026-12-19 · **Ramo:** `recuperacao/0b402e296` · **Plano:**
[`ciel-consolidar-variantes.md`](ciel-consolidar-variantes.md) · **Decisão:**
[`2026-12-19-consolidacao-decisao.md`](2026-12-19-consolidacao-decisao.md)

## Auditoria do commit `bdbb267fd`

As 98 linhas removidas foram conferidas uma a uma: todas eram refatorações com
comportamento equivalente. Nada precisou ser restaurado. O commit deixava as
variantes lado a lado sem nenhuma medição A/B; as ferramentas do Ciel venciam
em segurança e integração (política Go, estado no ramo, RPC, métricas) e as
variantes do Pi em fluidez de TUI.

## O que foi feito

| Tarefa | Entrega |
|---|---|
| 1 | Política Go: caminhos protegidos cobrem remoção e toda escrita do Bash e MCP; permission-gate só para modos que liberam escrita para todos; chave de decisão usa o projeto do pai em `cwd` delegado. |
| 2 | Merge Git pela política e pelo executor (`git-runner.ts`), sem `execFile`; fast-forward com texto próprio; merge iniciado não é morto; `git merge --abort` em falha. |
| 3 | Checkpoint Git pelo executor e pela política; restaura em diretório removido; aviso único por falha; raiz do repositório; oferta abortável. |
| 4 | `ask_question` absorve `question`: descrições, editor inline, 2 a 5 perguntas em abas. |
| 5 | `tasklist` absorve `todo`; `/tarefas` substitui `/todos` e `/ciel tarefas`. |
| 6 | Planejamento único com acompanhamento `[DONE:n]`, `/plano status|executar`, rodapé `plano n/m` e cartão de conclusão. |
| 7 | `/analise`, `/plan`, `/build` e autocompletar de `/ciel`. |
| 8 | Renderização do subagent na TUI; o payload enviado ao modelo continua enxuto. |
| 9 | Variante `subagent` no script de investigação, casos novos no smoke, Makefile e documentação. |

Depois da revisão final:

- O daemon Rust ganhou escrita sem seguir links (`noFollow`) para a restauração do checkpoint.
- O editor de refinamento do plano fecha no abort.
- O fetch/merge herda o ambiente do usuário (credenciais, tokens, proxies).
- A regra de arquivos de ambiente foi calibrada com o Gemini Decision: `env` como palavra inteira depois de um ponto (`.env`, `.env.local`, `prod.env`, `app.env.local`, `config.env.json`); ficam liberados modelos (`.example`, `.sample`, `.template`) e código-fonte (`config.env.ts`, `load.env.js`). A regra é a mesma em Go (`protectedPath`) e TypeScript (`isProtectedPath`).

## Validação

- `npm run check`, `make check`, `go test ./internal/policy ./internal/metrics`, `cargo test` do daemon (35).
- Testes Vitest dos arquivos afetados (216 na consolidação, 230 após a correção).
- `./test.sh`: 641 de 644 arquivos. As 3 falhas (`interactive-mode-compaction`, `interactive-mode-tree-navigation`, `regressions/4167`) existem desde `4b54199bc` e não foram tocadas.
- Recompilação (`make build-executor && make ciel-offline`) e smoke com `CIEL_EXECUTOR=rust`: verde, incluindo os casos novos.
- Revisão por tarefa feita pelo controlador; revisão final em três partes, uma rodada de correção e uma re-revisão.

## Decisões tomadas durante a execução

- Sem commits intermediários; cada tarefa foi preparada com `git add` explícito após revisão.
- `git-runner.ts` é o único módulo Git das funções de sessão (merge e checkpoint).
- `/plan status|executar` virou `/plano status|executar`; `/plan` troca de modo.
- Permission-gate simbólico pergunta só quando a escrita é para todos (`a`, `o` ou vazio).
- Com `CIEL_PROTECTED_PATHS=1`, `rm .env` e `rm -r node_modules` também são negados.
- A permissão do arquivo restaurado é aplicada por `chmod` (o daemon não tem a operação); o Ciel é uma CLI Linux.
- A revisão final foi dividida em três revisores (Go/Git, sessão, subagent/docs) por limite de contexto e cota.

Pontos menores registrados e deixados como estão: `/ciel modo <atual>` com a sessão ocupada responde sucesso; `/plano executar <nome>` sem `Plano:` roda sem acompanhamento; `/plano` seguido de TAB vai ao modelo; cancelar um questionário segue no RPC e cancela tudo na TUI; `/plano executar` não reaponta o plano carregado; a mensagem "Extension command" vale também para comandos internos; chamadas bloqueadas aparecem em `toolCalls` e não em `tools`; o payload do subagent pode vir sem `model`; o core usa o truncamento do pi-tui no resumo; um `as never` em teste; um daemon antigo ignora `noFollow` (recompilar é obrigatório).

## Pendências

1. **Subagents invisíveis.** `subagent` e `ciel_delegate` só são registrados quando ativos na abertura (`sdk.ts`); `/tools` não consegue ligá-los e `/implement` some. Opções: ativos por padrão em Implementação, ou sempre registrados e desligados (recomendado).
2. **Orientação do Guardian.** `prompts/guardian/policy.md` dá a mesma orientação ("não tente de novo, informe o que o modo não permite") para todo bloqueio. Para `comando-dinamico` o certo é reescrever com comandos literais (corrigido em 2026-12-20 com `policy-rewrite.md`). Continua aberto: a dica `ciel-analysis-tools` é ativada por qualquer pedido que comece com "analise", em qualquer modo, e lista só leitores. Ambos são anteriores à consolidação.
3. **Nome "Guardian" nos docs.** `docs/ciel.md` usa o nome para a política Go e aprovação e também para o observador. No código, Governance e `ciel-policy` decidem; `guardian.ts` só orienta.
4. **Próximo trabalho.** Guardian com o Gemini Decision (conduta binária, contexto por fatores, verificação determinística, contagem por assinatura de falha) e agregado de métricas em Go por pedido e modelo (`ciel metrics --distribution`). Medição pontual em 330 pedidos: mediana de 3 turnos e 21 s ativos; p90 de 11 turnos e cerca de 2,5 min; por turno, de 4,6 s (Claude Opus) a 25 s (Qwen 3.8 Max).
