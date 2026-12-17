# Ciel — plano de migração

**Go é a linguagem principal.** Usar Rust para o executor existente e para
operações que precisem de controle de baixo nível ou tenham um gargalo medido.
Conservar o runtime TypeScript até demonstrar paridade em cada substituição.

**Prioridade atual: investigação e resultados na CLI.** Antes da fase 10,
validar se o agente encontra os arquivos relevantes, confirma as conclusões e
mostra as evidências no terminal. O desenvolvimento do webchat está pausado.
O executor Go/Rust continua opcional pelos critérios da fase 5.

## Responsabilidades

| Linguagem | Responsabilidade | Local |
| --- | --- | --- |
| Go | CLI, configuração, terminal e servidor HTTP/SSE opcional | `cmd/ciel`, `cmd/ciel-server`, `internal/{config,tui,server}` |
| Go | Ciclo do agente, sessões, filas, subagentes e provedores migrados | `internal/{agent,session,subagent,provider,rpc}` |
| Go | Modos, regras, aprovações e encaminhamento de operações autorizadas | `internal/{policy,approval,executor}` |
| Go | JSONL, índices SQLite, memória, métricas e mapa do projeto | `internal/{history,storage,memory,metrics,projectmap}` |
| Rust | Arquivos, processos, terminais, monitoramento, busca e limites de saída | `packages/env/daemon` |
| TS/JS | Sessão e CLI atuais, SDK, catálogo, OAuth, provedores, MCP, CodeMode e extensões Pi | `packages/{coding-agent,agent,tui,ai,mcp,codemode}` |
| React + TS | Cliente web, histórico, modelos, aprovações e painel de execução | `web/` |

## Regras de migração

- A CLI local funciona sem HTTP. Os clientes compartilham o mesmo núcleo de
  sessão. A interface coleta a decisão do usuário; não implementa políticas.
- Um único runtime escreve a [árvore JSONL](packages/coding-agent/docs/session-format.md):
  hoje TS, futuramente Go. Índices derivados podem ser reconstruídos.
- Usar o [RPC JSONL](packages/coding-agent/docs/rpc.md) para o runtime TS e o
  [protocolo binário](packages/env/docs/protocol.md) para Rust. Não abrir um
  processo por ferramenta. Uma escrita sem confirmação não é repetida.
- Antes de trocar o padrão, executar os mesmos cenários nas duas implementações.
  Comparar eventos, resultados, erros e efeitos em disco. Documentar divergências
  intencionais nos [contratos](contracts/README.md) e reproduzir falhas em testes.
- Trad, Project Map, Ciel Export, `ciel-pi` e `ciel-omp` são referências externas.
  O checkout deve compilar e testar sem eles. Manter Durable, Chord, p2 e p4
  fora do caminho crítico da CLI.

## Entregas

### 1. Fundação do fork — TS

- [x] Publicar a CLI `ciel`, perfil `.ciel`, identidade própria, OAuth opcional
  e isolamento do atualizador. Validar ferramentas, CLI e RPC com modelo local.
  Commit `3d0a68f3d`.

### 2. Fundação de testes e contratos — Go + TS + Rust

- [x] Criar o módulo Go, os dois comandos e a estrutura de pacotes internos.
  Arquivos `doc.go` reservam responsabilidades futuras.
- [x] Unificar verificações, testes com detector de corridas, contratos,
  integração e cobertura no [Makefile](Makefile). Documentar em [TESTING.md](TESTING.md).
- [x] Testar o estado RPC com eventos intercalados, erros, cancelamento,
  separadores Unicode e dados privados do provedor. Comparar a sessão real
  do Go e do TS em [perfil temporário](scripts/ciel-smoke.mjs).
- [x] Comparar a leitura da CLI com os bytes do daemon em sete casos,
  incluindo BOM, UTF-8 inválido e truncamento. Executar testes Rust e as
  suítes de conformidade, operações aleatórias, processos e cancelamento.

### 3. Núcleo Go e cliente RPC — Go + TS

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
- [x] Integrar a mesma decisão ao [AgentSession](packages/coding-agent/src/core/agent-session.ts)
  antes do retorno por ausência de extensões em `_beforeToolCall()`. Cobrir
  ferramentas aninhadas, MCP, CodeMode e `executeBash()` do RPC.
- [x] Demonstrar ausência de efeitos após recusa, cancelamento, `ask` sem UI
  ou falha do avaliador, inclusive com `--no-extensions`. Testar duas respostas
  simultâneas e troca de ramo. Registrar motivo, chamada e chamada pai.
- [x] Definir [isolamento para extensões JS](SECURITY.md) com acesso direto ao sistema.
  A política de ferramentas só cobre as operações mediadas pelo runtime.

### 5. Executor especializado — Go + Rust

- [x] Implementar o cliente Go do daemon persistente: versão, recursos, fluxo,
  cancelamento, queda e encerramento. Evitar dependência do runtime Durable.
- [x] Ligar `read` pela [interface de operações](packages/coding-agent/src/core/tools/read.ts).
  Comparar imagens, arquivos grandes, erros, cancelamento, tempo e memória
  do processo Node com o [adaptador real](scripts/ciel-read-contract.mjs).
- [x] Integrar `ls`, `find`, `grep`, `write`, `edit`, `bash` e `powershell` por
  ferramenta. Reutilizar `rg` e `fd` com criação de processos substituível.
- [x] Validar diffs, escritas concorrentes, saída parcial, timeout, processos
  órfãos e perda de conexão após escrita. Portar `/ciel mudancas`, recuperação
  de timeout e `secure_sudo` com autenticação local externa ao processo.
- [x] Contar e selecionar texto no daemon. Medir a memória conjunta de Node,
  Go e Rust e reduzir a latência no [ensaio de 8 MiB](TESTING.md#leitura-e-executor-rust).
- [x] Validar autenticação real com `SUDO_ASKPASS` em
  [contêiner descartável](scripts/ciel-askpass.sh).
- [ ] Antes da ativação por padrão, comparar o PowerShell real no Windows
  com os dois executores. Node continua sendo o padrão.

### 6. Modos, instruções e skills — Go + TS

- [x] Aplicar Análise, Plan e Build no núcleo Go. Restaurar o modo do ramo,
  ajustar o prompt e testar `/ciel modo`, troca de ramo e retomada.
- [x] Integrar `ciel_consulta`, `ciel_skill_search` e `/ciel instrucoes`.
  Comparar as correções de Qwen com `packages/ai` e portar apenas as diferenças.
  [Testes de modos e modelos](TESTING.md#modos-e-modelos).

### 7. Histórico, memória e observabilidade — Go

- [x] Indexar sessões em SQLite. Testar reconstrução pelo JSONL preservando
  ramos e compactações, última linha incompleta, disco cheio e recuperação.
- [x] Definir persistência e escopo da memória por projeto. Correlacionar eventos
  de modelo, consumo, tentativas, ferramentas e aprovações sem expor segredos.
  Usar os testes de privacidade do Ciel Export como referência.
  [Contrato local](contracts/README.md#histórico-local) e
  [testes de recuperação e privacidade](TESTING.md#histórico-memória-e-métricas).

### 8. Mapa do projeto — Go + Rust

- [x] Usar o Project Map em Go como referência de inventário, dependências,
  símbolos e histórico. Medir cobertura de imports, memória e latência.
- [x] Validar que editar, mover ou apagar um arquivo produz o mesmo índice de
  uma varredura completa. Delegar ao Rust busca e monitoramento já disponíveis.
  [Contrato de `ciel_map`](contracts/README.md#mapa-do-projeto) e
  [medições](TESTING.md#mapa-do-projeto).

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
  e decisões por outro processo. Ver [limites atuais](SECURITY.md#servidor-local).

### Prioridade antes da fase 10 — CLI e qualidade da investigação

- [x] Mostrar finalidade, operação, estado, duração e resultados expansíveis.
  Resumir o último pedido por ramo e preservar a leitura após `--continue`.
  [Uso](README.md#acompanhar-o-trabalho-no-terminal) e [testes](TESTING.md#terminal-interativo).
- [x] Reproduzir a investigação de `internal/session` nas ferramentas: localizar
  [`state.go`](internal/session/state.go) e conferir paginação, busca e leitura
  direta. [Resultados e comparação em Build](TESTING.md#investigação-em-build).
- [x] Oferecer `ask_question` com escolhas, resposta livre e cancelamento, e
  `tasklist` com progresso no terminal e `/ciel tarefas` por ramo.
- [ ] Comparar o uso de `ciel_map` e das buscas nativas em Build com a mesma
  tarefa, revisão, modelo e esforço. Registrar acertos, falhas, tempo, consumo
  de cache e custo antes de mudar as ferramentas padrão.
- [x] Converter os 20 casos da análise estática de Bash em testes de
  [policy.Evaluate](internal/policy/policy_test.go), sem executar os comandos avaliados.

### 10. Subagentes — Go

- [ ] Adaptar o padrão de fila limitada e cancelamento do Trad. Isolar contexto,
  diretório, modelo, prazo e orçamento por agente.
- [ ] Testar cancelamento em cadeia, falha parcial, fila cheia e liberação de
  processos, inclusive sob `go test -race`.

### 11. Terminal nativo — Go

- [ ] Implementar conversa, editor, diffs, aprovações, rodapé e status.
  Validar em pseudoterminal e mapear [componentes exclusivos da TUI atual](packages/coding-agent/docs/rpc-extension-ui.md)
  antes de substituir `packages/tui`.

### 12. Runtime próprio e provedores — Go + compatibilidade TS/JS

- [ ] Portar o ciclo do agente, filas, tentativas e compactação. Comparar
  eventos e resultados com o runtime TS usando respostas simuladas.
- [ ] Transferir a escrita JSONL após validar retomada nos dois sentidos.
  Migrar provedores um a um com testes de autenticação, streaming e falhas.
- [ ] Manter JS para integrações ainda dependentes dele, incluindo extensões
  Pi e CodeMode. Preservar o manifesto `pi` e os contratos do SDK.

### 13. Distribuição — Go + Rust + JS opcional

- [ ] Definir nome público, versão, artefatos e canal de atualização próprios.
  Empacotar CLI Go, executor Rust, servidor opcional e camada JS de compatibilidade.
- [ ] Validar instalação, atualização e execução em máquina limpa, sem Pi global
  ou referências externas. Confirmar quais fluxos funcionam sem Node.js.
