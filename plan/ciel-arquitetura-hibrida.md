# Ciel — arquitetura híbrida para uso pessoal

17/12/2026 · `altvoratech/ciel`

**Registro do plano original.** As fases 0–6 foram concluídas. A fase 7
continua no [plano da base reduzida](ciel-base-enxuta-fase-7.md). Consulte o
[roteiro ativo](../docs/roteiro.md#roteiro-híbrido) para o andamento de cada entrega.

## Objetivo e escopo

Evoluir o Ciel como agente de programação de uso pessoal, com código aberto, executado diretamente do checkout. Linux é a plataforma prioritária. O Pi continua como base tecnológica. Reutilizar a TUI, o ciclo do agente e o SDK de IA permite concentrar o trabalho nas necessidades reais de uso da CLI.

Não há fase de distribuição: ficam fora do plano instaladores, publicação npm, empacotamento de runtimes, canal de atualização automática, versionamento para releases e suporte multiplataforma obrigatório. Manter instruções de preparação, compilação e uso local. O webchat permanece pausado; a autenticação do cliente local continua pendente para quando o desenvolvimento for retomado.

## Responsabilidades

| Camada | Responsabilidades | Código de referência |
| --- | --- | --- |
| TypeScript em Node.js | TUI, ciclo do agente, sessão e contexto, filas, streaming, provedores, OAuth, ferramentas, MCP, CodeMode, extensões, skills e subagentes | `packages/{coding-agent,agent,ai,tui,mcp,codemode,schema,telemetry}` |
| Go | Entrada da CLI, comandos locais, RPC, políticas, aprovações, memória, histórico, índices SQLite, métricas, digest, ProjectMap, ponte do executor e servidor HTTP/SSE opcional | `cmd/ciel*`, `internal/` |
| Rust | Operações nativas de arquivos e processos, inventário, monitoramento, busca e análise sintática do Bash para exibição | `packages/env/daemon`, `cmd/ciel-bash-view` |

Node.js é o padrão. Avaliar Bun apenas diante de benefício concreto. Python não integra a infraestrutura do Ciel; isso não restringe a análise de projetos escritos em Python.

### Fluxo local

```text
ciel (Go) ──> terminal TS ──> AgentSession (TS) ──> árvore JSONL
ciel state/prompt (Go) ── RPC JSONL ──> AgentSession (TS)
                                        ├── JSONL ──> ciel-policy (Go)
                                        ├── binário ──> ciel-map (Go) ──> pi-env (Rust)
                                        ├── binário ──> ciel-executor (Go) ──> pi-env (Rust)
                                        └── stdin/JSON ──> ciel-bash-view (Rust)
ciel history/metrics/digest (Go) ──> JSONL e índice derivado em SQLite
ciel memory (Go) ──> notas SQLite por projeto e perfil
```

- `AgentSession` é a única responsável por gravar a árvore da sessão. Os índices de histórico são derivados; as notas de memória são independentes.
- Terminal, impressão e RPC compartilham o comportamento da sessão. A CLI local funciona sem servidor HTTP.
- A interface coleta decisões, Go aplica políticas e a sessão registra o resultado. Uma aprovação vale uma vez. Não repetir escritas sem confirmação.
- Uma troca de linguagem precisa resolver uma limitação demonstrada e justificar o custo de manutenção e sincronização com o Pi.

## Fases de execução

### 0. Realinhamento arquitetural

- [x] Atualizar `AGENTS.md`, `docs/ciel.md` e `TODO.md` com o escopo pessoal, as responsabilidades e a prioridade da CLI Linux. Alinhar as orientações de uso local no `README.md`.
- [x] Preservar o histórico das entregas existentes. Encerrar as avaliações de TUI e motor próprios em Go (antigas fases 11 e 12) e retirar a distribuição (antiga fase 13) do roteiro ativo.
- [x] Registrar a decisão de manter os provedores e o ciclo do Pi. Revisar as reservas `internal/{agent,provider,subagent,tui}/doc.go`, sem tratar os nomes como obrigação de implementação.
- [x] Manter a sincronização seletiva com `upstream` e as referências externas fora das dependências do Ciel.

**Conclusão:** documentação e instruções concordam sobre quem controla a sessão, quem executa as operações e quais entregas têm prioridade. Primeira entrega apenas documental.

### 1. Simplificação do build local

- [x] Conferir o grafo de imports, o empacotador, os recursos do visualizador HTML usados por Go e os requisitos de compilação do daemon Rust.
- [x] Criar um caminho de build específico para a CLI, por exemplo `npm run build:ciel`, com `telemetry`, `schema`, `tui`, `codemode`, `mcp`, `ai`, `agent` e `coding-agent` na ordem de dependência. Prever recompilação com catálogos locais.
- [x] Integrar com os alvos existentes `make build` e `make build-executor`. Documentar o que exige o daemon, incluindo `ciel_map` e `/ciel mudancas`.
- [x] Validar o build da CLI sem compilar Chord, Durable, o cliente TS de Env, Evals, p2, p4 ou webchat. Preservar o daemon `packages/env/daemon`, os diretórios e os comandos gerais do monorepo.
- [x] Comparar tempo de compilação e tamanho dos artefatos com o build atual.

**Conclusão:** o caminho local funciona em checkout limpo, sem depender de `dist/` anteriores. CLI, RPC, governança, digest e mapa funcionam com os respectivos binários presentes.

### 2. Consolidar as integrações

- [x] Revisar `contracts/README.md` contra os fluxos reais de RPC, política, mapa, executor e visualizador Bash. Reutilizar os protocolos existentes.
- [x] Conferir inicialização sob demanda, duração das conexões, cancelamento, limites, timeouts, perda de conexão e encerramento dos filhos.
- [x] Conferir a gravação única da sessão, a retomada por ramo e as decisões de governança em terminal, impressão e RPC.
- [x] Medir memória conjunta de Node, Go e Rust em repouso, durante o trabalho e após o encerramento. Corrigir lacunas reproduzíveis.

**Conclusão:** cancelar, retomar ou encerrar uma sessão não deixa processos órfãos, não repete operações e não mistura eventos entre sessões.

### 3. Qualidade da investigação

- [x] Reproduzir o cenário de `internal/session` descrito em `TESTING.md` e incluir tarefas com caminhos desconhecidos e dependências indiretas.
- [x] Comparar `read,ciel_map` com `read,ls,find,grep` em Build, mantendo revisão, tarefa, modelo e esforço. Alternar a ordem e separar índice frio de índice aquecido.
- [x] Registrar acertos, consumidores omitidos, evidências, duração, chamadas, erros, tokens, cache e custo quando disponíveis. Distinguir resultados simulados de medições reais.
- [x] Ajustar instruções, paginação e apresentação conforme as falhas observadas. Avaliar resolução de imports Rust no ProjectMap.

**Conclusão:** definir quando usar mapa ou busca direta com base em resultados reproduzíveis. Documentar a decisão antes de alterar os padrões.

### 4. Evoluir o executor Rust

- [x] Comparar Node e Go/Rust por ferramenta: `read`, `write`, `edit`, `ls`, `find`, `grep`, `bash` e, quando aplicável, `powershell`.
- [x] Medir latência, memória e custo da ponte com arquivos pequenos e grandes. Conferir resultados, erros, diffs e efeitos em disco.
- [x] Validar concorrência, saída parcial, timeouts, perda de conexão após escrita e cancelamento de processos.
- [x] Escolher o padrão por ferramenta no Linux conforme equivalência e ganho medido. Manter a seleção explícita via `CIEL_EXECUTOR`. A validação de PowerShell real no Windows não bloqueia a decisão para Linux.
- [x] Considerar integração direta via N-API somente se o custo da ponte for um gargalo demonstrado.

**Referência:** `TESTING.md` registra 6,4 ms em Node e 2,7 ms com `readText` Go/Rust para uma leitura de 8 MiB em Linux. Essa amostra não representa todas as operações.

**Conclusão:** cada mudança de padrão tem evidência de benefício, testes de equivalência e alternativa disponível para comparação.

### 5. Personalizar a TUI existente

- [x] Usar `packages/tui` e a interface de `packages/coding-agent` como base. Preservar editor, teclado configurável, renderização incremental, Markdown, temas e extensões.
- [x] Revisar a experiência atual antes de alterar componentes. Priorizar agrupamento de chamadas, exibição de resultados e evidências, progresso, consumo e contexto.
- [x] Melhorar aprovações, perguntas e navegação entre ramos onde houver problemas reproduzíveis. Preparar a visualização de subagentes para a fase 6.
- [x] Validar em terminal real com perfil temporário: streaming, diffs, expansão de detalhes, cancelamento, retomada e diferentes larguras.

**Conclusão:** interface própria do Ciel sobre a base existente, com informações recuperáveis após `--continue` sem repetir chamadas.

### 6. Subagentes em TypeScript

- [x] Examinar o SDK do Pi e criar uma primeira delegação com sessões independentes em TypeScript.
- [x] Isolar contexto, diretório, modelo, ferramentas, prazo e orçamento por tarefa. Propagar as restrições do pai e aplicar a política Go às operações.
- [x] Implementar fila limitada, cancelamento em cadeia, tratamento de falha parcial e liberação de recursos.
- [x] Devolver resultados estruturados à sessão principal e integrar progresso, consumo e encerramento à TUI e às métricas.
- [x] Testar isolamento entre tarefas, fila cheia, falha de um filho, cancelamento do pai e encerramento sem processos órfãos.

**Conclusão:** a sessão principal delega tarefas independentes em paralelo, acompanha o andamento e recebe os resultados sem misturar os contextos.

### 7. Diferenciais do Ciel — evolução contínua

- [ ] Priorizar melhorias de ProjectMap, memória por projeto, recuperação de contexto, digest, métricas e governança com base no uso cotidiano.
- [ ] Avaliar automações, perfis por modelo, ferramentas externas e subagentes especializados conforme surgirem necessidades reais.
- [ ] Para cada melhoria, registrar o problema, um exemplo, o resultado esperado e a forma de verificar o ganho.

**Conclusão por melhoria:** o fluxo de uso pessoal que motivou a mudança melhora de forma verificável.

## Verificação e retomada

Antes de cada etapa, conferir o estado atual do checkout e as instruções de `AGENTS.md`. Usar `docs/ciel.md`, `TODO.md`, `contracts/README.md` e `TESTING.md` como referências.

Para mudanças de código, executar `npm run check` e os testes específicos da área. Após mudanças de sessão, identidade, autenticação ou empacotamento local, recompilar e executar `node scripts/ciel-smoke.mjs`. Para contratos entre linguagens, usar `make test-contract` e `make test-integration` conforme a área. Usar perfis temporários e provedor local nos testes de integração.

Ao concluir cada fase, registrar o que foi validado, as medições relevantes e as pendências. Antes de substituir uma implementação, comparar o custo de estendê-la com o ganho observado da alternativa.
