# Ciel — plano de evolução

**Fase 7: medir como o modelo investiga o projeto.** A base reduzida passou
na [verificação em cópia limpa](testes.md#base-reduzida). As 14 sessões
de `npm run investigate` passaram com ferramentas reais e modelo simulado.
Na [revisão dos prompts](../plan/ciel-prompts-fase-7.md), os 18 cenários mantiveram
as mesmas ferramentas declaradas e o total de caracteres caiu 20,7%.

Próximo passo (7.3): repetir os pedidos aberto e guiado com `--live`, modelo real,
esforço fixo, orçamento e perfil temporário. Conferir as fontes das respostas
e os eventos de delegação antes de mudar a seleção padrão de ferramentas.
[Plano](../plan/ciel-base-enxuta-fase-7.md) · [Procedimento e resultados](testes.md#ensaio-da-fase-7).
Webchat pausado; executor Go/Rust e delegação em Implementação são opcionais.

**Decisão de arquitetura · 17/12/2026.** O Pi é a base tecnológica do Ciel.
Reutilizar o que funciona, estender o que falta e substituir o que tiver uma
implementação melhor, considerando desempenho, controle e custo de manutenção.

**Escopo:** código aberto para uso pessoal no Linux, executado do checkout.
Manter a TUI, o ciclo do agente e os provedores do Pi em TypeScript sobre
Node.js. Go fornece serviços locais e Rust executa operações nativas.
Python não é dependência da infraestrutura. Avaliar Bun só se houver um
benefício concreto. Não há plano de distribuição.

## Responsabilidades atuais

| Linguagem | Responsabilidade | Local |
| --- | --- | --- |
| TS/JS | Terminal interativo, ciclo do agente, filas, modos, sessões e escrita JSONL | `packages/{coding-agent,agent,tui}` |
| TS/JS | SDK, catálogo, OAuth, provedores, MCP, CodeMode e extensões Pi | `packages/{coding-agent,ai,mcp,codemode}` |
| Go | Entrada da CLI, comandos locais, cliente RPC e servidor HTTP/SSE opcional | `go/cmd/{ciel,ciel-server}`, `go/internal/{config,rpc,server}` |
| Go | Política por modo, aprovações e cliente do executor Rust | `go/internal/{policy,approval,executor}` |
| Go | Leitura do JSONL, índices SQLite, memória, métricas, digest e mapa do projeto | `go/internal/{history,storage,memory,metrics,digest,projectmap}` |
| Rust | Arquivos, processos, monitoramento, busca, limites de saída e análise de Bash | `rust/crates/env`, `rust/crates/bash-view` |
| React + TS | Cliente web, histórico, modelos, aprovações e painel de execução | `web/` |

`go/internal/session` descreve o estado que o cliente Go consulta. A TUI, os
provedores e a coordenação dos filhos permanecem em TypeScript.

## Conhecimento e pendências

- [x] Reunir [capacidades](arquitetura/ferramentas-nativas.md),
  [decisões](decisoes/README.md) e [investigações](investigacoes/README.md).
- [x] Carregar `ciel-readers` por sessão persistente e ativar os dois leitores
  com `CIEL_GO_READERS=1` sem exigir `--tools`. Validar exclusões, retomada e
  falhas do manifesto no [ensaio local](testes.md#leitores-go-opcionais).
- [ ] Conferir a resolução de diretórios do extrator de transcrições frente ao
  runtime e explicitar o recorte de ramos antes de usá-lo como fonte de auditoria.
- [ ] Isolar do ambiente os três testes que falham com `CIEL_GO_READERS=1` definido
  no shell, usando `vi.stubEnv`.
- [ ] Enviar ao modelo em inglês a mensagem de prazo de aprovação vencido
  (`governance.ts`), como as demais respostas da governança.

[Obrigações do Guardian](investigacoes/skillgate-guardian.md) são proposta,
não entrega aprovada. O próximo ensaio continua sendo 7.3.

## Critérios de evolução

- A CLI local funciona sem HTTP. Os clientes compartilham o mesmo núcleo de
  sessão. A interface coleta a decisão do usuário; não implementa políticas.
  Uma recusa bloqueia a operação e informa o motivo ao agente, sem encerrar o
  turno nem exigir nova confirmação para prosseguir com trabalho independente.
- A sessão TypeScript é a única escritora da [árvore JSONL](../packages/coding-agent/docs/session-format.md).
  Índices derivados podem ser reconstruídos.
- Usar o [RPC JSONL](../packages/coding-agent/docs/rpc.md) para o runtime TS e o
  [protocolo binário](../packages/env/docs/protocol.md) para Rust. Reutilizar a conexão do executor, sem abrir um
  daemon por operação. Os leitores Go experimentais invocam um binário à parte. Uma escrita sem confirmação não é repetida.
- Antes de trocar o padrão, executar os mesmos cenários nas duas implementações.
  Comparar eventos, resultados, erros e efeitos em disco. Documentar divergências
  intencionais nos [contratos](../contracts/README.md) e reproduzir falhas em testes.
- Comparar o custo de adaptar e [sincronizar o Pi](ciel.md#sincronizar-com-o-pi)
  com o de manter a alternativa para os fluxos que o Ciel usa. Registrar o ganho observado e
  as dependências restantes antes de adotar uma substituição.
- Trad, Project Map, Ciel Export, `ciel-pi` e `ciel-omp` são referências externas.
  O checkout deve compilar e testar sem eles.

## Histórico de entregas

### 1. Fundação do fork — TS

- [x] Criar a CLI `ciel`, perfil `.ciel`, identidade própria, OAuth opcional
  e isolamento do atualizador. Validar ferramentas, CLI e RPC com modelo local.
  Commit `3d0a68f3d`.

### 2. Fundação de testes e contratos — Go + TS + Rust

- [x] Criar o módulo Go, os dois comandos e a estrutura de pacotes internos.
  As quatro reservas `doc.go` sem implementação saíram na redução da base.
- [x] Unificar verificações, testes com detector de corridas, contratos,
  integração e cobertura no [executor de tarefas](../scripts/tasks.mjs), antes um Makefile. Documentar no [guia de testes](testes.md).
- [x] Testar o estado RPC com eventos intercalados, erros, cancelamento,
  separadores Unicode e dados privados do provedor. Comparar a sessão real
  do Go e do TS em [perfil temporário](../scripts/ciel-smoke.mjs).
- [x] Comparar a leitura da CLI com os bytes do daemon em sete casos,
  incluindo BOM, UTF-8 inválido e truncamento. Executar testes Rust e as
  suítes de conformidade, operações aleatórias, processos e cancelamento.

### 3. CLI Go e cliente RPC do runtime TypeScript

- [x] Localizar o runtime pelo manifesto do checkout. Implementar `state` em
  memória e `state --continue` por `get_state`, sem chamar o provedor.
- [x] Manter um processo RPC por sessão ativa. Correlacionar comandos simultâneos
  por ID, separar stderr e encerrar o filho ao fechar a sessão.
- [x] Enviar `prompt`, distinguir `handled` de `started` e aguardar `agent_settled`
  nas execuções iniciadas, inclusive com tentativas e compactação.
- [x] Testar `abort`, processo travado, saída inesperada, resposta incompleta
  e retomada. Garantir que eventos não cruzem sessões.

### 4. Governança e aprovações — Go + TS

- [x] Portar as regras de `ciel-pi/src/policy/` para Go. Testar `allow`, `ask`,
  `deny`, aprovação de uso único, recusas por ramo e `/ciel reabrir`.
- [x] Permitir `write` e `edit` externos por diretório no ramo, com registro
  privado, retomada, `/ciel permissoes`, `/ciel revogar` e métricas. Reproduzir
  a sequência de 29 aprovações em `go/internal/approval/replay_test.go`.
- [x] Integrar a mesma decisão ao [AgentSession](../packages/coding-agent/src/core/session/agent-session.ts)
  antes do retorno por ausência de extensões em `_beforeToolCall()`. Cobrir
  ferramentas aninhadas, MCP, CodeMode e `executeBash()` do RPC.
- [x] Demonstrar ausência de efeitos após recusa, cancelamento, `ask` sem UI
  ou falha do avaliador, inclusive com `--no-extensions`. Testar duas respostas
  simultâneas e troca de ramo. Registrar motivo, chamada e chamada pai.
- [x] Distinguir prazo de aprovação vencido de falha do avaliador. Registrar
  pedido, montagem no terminal, emissão RPC e expiração sem copiar o comando.
  O teste `expires a push review without publishing and requires a new approval`
  ([governança](../packages/coding-agent/test/suite/agent-session-governance.test.ts))
  confirma, com remoto temporário, que a aprovação tardia não executa o push.
- [x] Definir [isolamento para extensões JS](../.github/SECURITY.md) com acesso direto ao sistema.
  A política de ferramentas só cobre as operações mediadas pelo runtime.

### 5. Executor especializado — Go + Rust

- [x] Implementar o cliente Go do daemon persistente: versão, recursos, fluxo,
  cancelamento, queda e encerramento. Evitar dependência do runtime Durable.
- [x] Ligar `read` pela [interface de operações](../packages/coding-agent/src/core/tools/read.ts).
  Comparar imagens, arquivos grandes, erros, cancelamento, tempo e memória
  do processo Node com o [adaptador real](../scripts/ciel-read-contract.mjs).
- [x] Integrar `ls`, `find`, `grep`, `write`, `edit`, `bash` e `powershell` por
  ferramenta. Reutilizar `rg` e `fd` com criação de processos substituível.
- [x] Validar diffs, escritas concorrentes, saída parcial, timeout, processos
  órfãos e perda de conexão após escrita. Portar `/ciel mudancas`, recuperação
  de timeout e `secure_sudo` com autenticação local externa ao processo.
- [x] Contar e selecionar texto no daemon. Medir a memória conjunta de Node,
  Go e Rust e reduzir a latência no [ensaio de 8 MiB](testes.md#leitura-e-executor-rust).
- [x] Validar autenticação real com `SUDO_ASKPASS` em
  [contêiner descartável](../scripts/ciel-askpass.sh).
- O PowerShell real depende de validação no Windows. Essa pendência não
  bloqueia decisões por ferramenta no Linux.

### 6. Modos, instruções e skills — Go + TS

- [x] Restaurar Análise, Planejamento e Implementação por ramo e ajustar o prompt na sessão TS.
  Aplicar as restrições do modo na política Go. Testar `/ciel modo`, troca de
  ramo e retomada.
- [x] Adiar a troca de modo até o fim do pedido, inclusive após Esc. Mostrar a
  pendência na TUI, no SDK e no RPC; persistir apenas o modo efetivado.
- [x] Integrar `ciel_consulta`, `ciel_skill_search` e `/ciel instrucoes`.
  Comparar as correções de Qwen com `packages/ai` e portar apenas as diferenças.
  [Testes de modos e modelos](testes.md#modos-e-modelos).
- [x] Selecionar instruções por família e geração e listar todas as ferramentas
  declaradas em `<tools>`. Ver [regras e critérios de comparação](perfis-de-modelo.md).

### 7. Histórico, memória e observabilidade — Go

- [x] Indexar sessões em SQLite. Testar reconstrução pelo JSONL preservando
  ramos e compactações, última linha incompleta, disco cheio e recuperação.
- [x] Definir persistência e escopo da memória por projeto. Correlacionar eventos
  de modelo, consumo, tentativas, ferramentas e aprovações sem expor segredos.
  Usar os testes de privacidade do Ciel Export como referência.
  [Contrato local](../contracts/README.md#histórico-local) e
  [testes de recuperação e privacidade](testes.md#histórico-memória-e-métricas).

### 8. Mapa do projeto — Go + Rust

- [x] Usar o Project Map em Go como referência de inventário, dependências,
  símbolos e histórico. Medir cobertura de imports, memória e latência.
- [x] Validar que editar, mover ou apagar um arquivo produz o mesmo índice de
  uma varredura completa. Delegar ao Rust busca e monitoramento já disponíveis.
  [Contrato de `ciel_map`](../contracts/README.md#mapa-do-projeto) e
  [medições](testes.md#mapa-do-projeto).

### 9. Servidor e webchat — Go + React

- [x] Fornecer servidor em loopback com porta configurável, `GET /healthz`
  e encerramento controlado. Testar o contrato HTTP e a abertura da porta.
- [x] Adaptar as rotas HTTP/SSE e o React de `ciel-omp`. Reproduzir os 17
  cenários SSE, incluindo desconexão, retomada e aprovações expiradas ou de outro chat.
- [x] Emitir `tool_start` após a decisão, mesmo que o Pi emita `tool_execution_start`
  antes dela. Preservar início/fim com erro em caso de bloqueio.
- [x] Abrir no terminal uma conversa da web e vice-versa. Conferir histórico,
  modo e modelo por conversa sem alterar o padrão do perfil.
- [ ] Ao retomar a web, autenticar o cliente local e testar acesso às conversas
  e decisões por outro processo. Ver [limites atuais](../.github/SECURITY.md#servidor-local).

### CLI e qualidade da investigação

- [x] Mostrar finalidade, operação, estado, duração e resultados expansíveis.
  Resumir o último pedido por ramo e preservar a leitura após `--continue`.
  [Uso](uso.md#acompanhar-o-trabalho-no-terminal) e [testes](testes.md#terminal-interativo).
- [x] Reproduzir a investigação de `go/internal/session` nas ferramentas: localizar
  [`state.go`](../go/internal/session/state.go) e conferir paginação, busca e leitura
  direta. [Resultados e comparação em Implementação](testes.md#investigação-em-implementação).
- [x] Oferecer `ask_question` com escolhas, resposta livre e cancelamento, e
  `tasklist` com progresso no terminal e `/tarefas` por ramo.
- [x] Comparar as evidências de `ciel_map` e das buscas nativas em Implementação
  com o provedor local e roteiros fixos.
- [ ] Comparar a escolha autônoma, respostas, cache e custo com o mesmo modelo
  real e esforço em perfil temporário antes de mudar as ferramentas padrão.
- [x] Converter os 20 casos da análise estática de Bash em testes de
  [policy.Evaluate](../go/internal/policy/policy_test.go), sem executar os comandos avaliados.

## Roteiro híbrido

As avaliações de TUI e motor em Go (antigas fases 11 e 12) foram encerradas
em favor da base TypeScript. A antiga fase 13 de distribuição saiu do escopo.

- [x] 0. Definir responsabilidades e escopo local.
- [x] 1. [Build local](testes.md#build-local-da-cli) com oito pacotes e os
  componentes nativos: `npm run build` e `npm run build:offline`.
- [x] 2. Validar [contratos](../contracts/README.md), cancelamento, retomada,
  consumo de memória e encerramento dos processos.
- [x] 3. [Dez investigações simuladas](testes.md#investigação-em-implementação):
  preferir busca dirigida em caminhos conhecidos e `trace` para relações indiretas.
- [x] 4. [Comparar sete ferramentas Linux](testes.md#leitura-e-executor-rust).
  Manter Node por padrão e `CIEL_EXECUTOR` para seleção explícita.
- [x] 5. Numerar caminhos e respostas na TUI. Conferir streaming, expansão,
  cancelamento e retomada no terminal em três larguras.
- [x] 6. [Delegar investigações pelo SDK](testes.md#delegação-e-retomada)
  com fila limitada, isolamento, falha parcial, orçamento e cancelamento em cadeia.
- [x] 7.0. Ligar `main.rs` a `text.rs` no mapa e verificar
  a cadeia com `trace` e a declaração `mod text;` no código.
- [x] 7.1. Reduzir o grafo do checkout, migrar os contratos locais de Env
  e comparar investigações dirigidas, inclusive com duas tarefas delegadas.
- [x] 7.2. [Revisar prompts e diálogos](../plan/ciel-prompts-fase-7.md). Separar
  perguntas, confiança no projeto e aprovação de uma chamada. Validar a
  composição nos três modos, a recuperação de tarefas e os clientes RPC.
- [x] [Exigir o documento ligado ao código](decisoes/009-guardiao-de-documentacao.md)
  em commits, pushes e CI, com o mapa do projeto como fonte.
- [ ] 7.3. [Medir escolhas autônomas](testes.md#ensaio-da-fase-7) e revisar
  as respostas do modelo real, incluindo idioma, fontes e uso das ferramentas.
  As [observações exploratórias de 21/12](perfis-de-modelo.md#observações-exploratórias-e-próximo-ensaio)
  compararam modelos sem controle de variáveis; o OMP usa um prompt único para
  todos os modelos, sem complemento por família. Repetir com revisão, modelo,
  esforço e ferramentas fixos e separar o efeito do perfil do da lista `<tools>`.

A fase 7 continua conforme o uso. Registrar o problema, um exemplo e o ganho
verificado para cada melhoria de mapa, memória, digest, governança ou perfis.
