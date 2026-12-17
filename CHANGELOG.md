# Changelog do Ciel

Mudanças do fork desde o [Pi 1.10.0](https://github.com/earendil-works/pi/commit/026b82d03).
O Ciel é executado a partir do código-fonte. `ciel --version` ainda mostra a
versão do pacote interno, não uma versão publicada do fork.

## [Unreleased]

### Added

- CLI Go com `ciel state` para consultar uma sessão em memória e `ciel state
  --continue` para inspecionar a última conversa sem chamar o provedor.
- `ciel prompt` envia vários turnos pelo mesmo processo RPC, permite selecionar
  o modelo, retomar a conversa e emitir eventos JSONL com `--json`.
- Cancelamento com Ctrl+C e prazo por turno. Se o processo parar de responder,
  o cliente encerra a conexão sem reenviar a mensagem.
- `ciel-server` com `GET /healthz` em endereço local e encerramento controlado.
- Avaliador Go por sessão para terminal, impressão e RPC, inclusive sem extensões.
  Aprovações valem uma vez. Recusas acompanham o ramo e podem ser reabertas
  com `/ciel reabrir <id>`.
- [Verificação integrada](TESTING.md) com provedor simulado, testes de concorrência
  e falhas, cobertura Go e comparação da leitura TypeScript com o daemon Rust.
- [Fundação do fork](https://github.com/altvoratech/ciel/commit/3d0a68f3d081326c164abd6a34c57adc5e55d5d7):
  identidade Ciel, perfil `~/.ciel/agent/`, configuração `.ciel` por projeto
  e variáveis `CIEL_*`.
- Executor Go/Rust experimental por sessão, selecionável com `CIEL_EXECUTOR`.
  Recupera a conexão em uma nova operação sem repetir escritas.
- `/ciel mudancas` para consultar Git sem chamar o modelo e `secure_sudo`
  opcional com aprovação no terminal e autenticação local pelo sistema.
- `/ciel modo` para alternar entre Análise, Plan e Build e `/ciel instrucoes`
  para controlar perfis por família de modelo. As escolhas acompanham o ramo.
- `ciel_consulta` para combinar leituras em JavaScript e `ciel_skill_search`
  para localizar skills sem enviar o catálogo inteiro a cada pedido.
- `ciel history` e `ciel metrics` para consultar a árvore e o consumo por
  ramo em um índice SQLite reconstruível a partir das conversas.
- `ciel memory` para guardar notas locais por projeto e `ciel prompt --memory`
  para incluir uma nota selecionada na conversa.
- `ciel_map` em Análise, Plan e Build para consultar arquivos, símbolos,
  dependências, impacto e mudanças entre varreduras locais.
- Webchat React no `ciel-server`, com streaming HTTP/SSE, painel de execução,
  aprovações e retomada das conversas do terminal com modo e modelo por sessão.
- Terminal interativo com finalidade opcional por chamada, estado, duração,
  prévias do mapa e contagem de linhas lidas. O rodapé resume as ferramentas,
  erros e custo estimado do último pedido no ramo ativo.
- [Session Digest](docs/ciel.md#session-digest-export-para-revisão) experimental:
  `ciel digest` extrai pedidos e respostas finais de um export Markdown do
  OpenCode para revisão local, com referências às linhas de origem e sem LLM.
- `ciel digest` também resume sessões JSONL do Ciel por ramo. `/digest` salva
  o visualizador do `/export` com a camada digest: métricas do ramo, turnos
  com filtros de falhas e Guardian e botões que baixam o diálogo filtrado em
  Markdown e o relatório em JSON. `/export` continua gerando a transcrição
  completa.
- `ask_question` para oferecer opções, receber texto livre ou pular uma
  pergunta sem conceder aprovação. `tasklist` mostra o progresso no terminal
  e `/ciel tarefas` consulta a lista do ramo, inclusive após compactação.
- Visualização do Bash em Rust com duração, códigos de saída por etapa e
  acesso ao comando original com **Ctrl+O**. `make build` requer Cargo.
- `ciel_delegate` opcional em Build para investigar em até duas sessões de
  leitura simultâneas. O pai registra o lote, as respostas e o consumo.
- `ciel_map` reconhece declarações de módulos Rust como `mod text;` e mostra
  os arquivos na ordem do caminho encontrado por `trace`.
- `make verify-cli` verifica a CLI sem instalar a web. `npm run investigate`
  compara leituras, mapa e delegação em [14 sessões offline](TESTING.md#ensaio-da-fase-7).
  O modo `--live` exige perfil temporário, modelo, esforço, prazo e limite de custo entre sessões.

### Changed

- `make build` gera a entrada principal em `.artifacts/ciel`. Sem argumentos,
  ela abre a interface TypeScript. `--model`, `--continue` e `--resume` chegam
  ao terminal pelo mesmo executável.
- O Ciel não fornece um canal de atualização. A integração Google AI
  Ultra requer um cliente OAuth registrado para o fork.
- Os lançadores de desenvolvimento `pi-test.*` passaram para `scripts/ciel-dev.*`.
  O laboratório de avaliações também pode usar um checkout externo do Pi.
- O Bash do modelo adota prazo padrão de 600 segundos, configurável por
  `CIEL_BASH_TIMEOUT_SECONDS`. O prazo explícito tem precedência.
- Ajustes de esforço e orçamento para Qwen 3.8, GLM e DeepSeek nos quatro
  provedores Qwen Token Plan.
- Prompt padrão inspirado no OMP, com inventário de ferramentas por pedido,
  orientações de investigação e instruções de edição e aprovação em Build.
- Análise e Plan ativam `ls`, `find` e `grep`. Antes, sem o shell, o agente
  ficava só com `read` e não conseguia listar pastas nem buscar no projeto.
- O executor Go/Rust conta e seleciona texto no daemon com `readText`. No
  [ensaio de 8 MiB](TESTING.md#leitura-e-executor-rust), a mediana caiu de
  25,3 ms para 2,7–3,5 ms. Node continua sendo o padrão.
- O terminal resume as skills em uma linha e o modelo pode buscá-las sob
  demanda por padrão. `CIEL_SKILLS_MODE=index` inclui nomes e descrições;
  `native` também inclui os caminhos.
- `ciel metrics` identifica `ciel_map`, `ask_question` e `tasklist` pelo nome
  sem incluir argumentos ou respostas.
- A TUI mostra o turno, a fase da resposta, o tempo, a estimativa de tokens,
  as ferramentas em andamento e a espera por aprovação. O rodapé avisa
  quando o modelo passa 45 s sem enviar atualizações.
- O HTML do digest é o próprio visualizador do `/export` com a sessão inteira
  embutida e o relatório do ramo como camada adicional, em vez de uma tela
  separada.
- O build npm usa os oito pacotes da CLI. Env passou a ser privado, com o daemon
  Rust e suporte de protocolo para testes. O [laboratório CodeMode/MCP](packages/coding-agent/lab/)
  mantém seis cenários no `coding-agent`.

### Fixed

- A política Bash agora pede aprovação em 14 casos antes liberados, incluindo
  execução indireta, alterações em árvores de trabalho Git e operações com
  `find -exec`, `rsync --delete` e extração de arquivos.
- A política protege o perfil padrão `~/.ciel/agent/` mesmo quando a sessão
  usa outro perfil via `--agent-dir` ou `CIEL_CODING_AGENT_DIR`.
- `make test-contract` funciona após o build da CLI sem `packages/env/dist`.
- A consulta do catálogo informa `pi-version` explicitamente, preservando a
  identificação do Ciel e a seleção de modelos compatíveis.

### Removed

- Aplicativos p2, p2-mac, p4, p4-mac e p4-windows; Chord, Durable, Evals,
  cliente remoto de Env, reservas Go `agent`, `provider`, `subagent` e `tui`
  e automações de distribuição, publicação e releases herdadas.
