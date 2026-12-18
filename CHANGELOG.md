# Changelog do Ciel

Mudanças do fork desde o [Pi 1.10.0](https://github.com/earendil-works/pi/commit/026b82d03).
O Ciel é executado a partir do código-fonte. `ciel --version` ainda mostra a
versão do pacote interno, não uma versão publicada do fork.

## [Unreleased]

### Breaking Changes

- Clientes RPC devem tratar `method: "approval"` pelo `id` e `toolName` e
  responder com `decision: "approve"` ou `"refuse"`. A seleção por texto não
  autoriza chamadas. Veja os [exemplos de diálogo](packages/coding-agent/docs/rpc-extension-ui.md#approval).
- `ask_question` e `tasklist` devolvem [texto JSON](contracts/README.md#atividade-no-terminal).
  No catálogo web, `mayRequireApproval` substitui `requiresApproval` e indica
  que a política pode exigir revisão conforme os argumentos da chamada.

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
- `/ciel modo` para alternar entre Análise, Planejamento e Implementação e `/ciel instrucoes`
  para controlar perfis por família de modelo. As escolhas acompanham o ramo.
- `ciel_consulta` para combinar leituras em JavaScript e `ciel_skill_search`
  para localizar skills sem enviar o catálogo inteiro a cada pedido.
- `ciel history` e `ciel metrics` para consultar a árvore e o consumo por
  ramo em um índice SQLite reconstruível a partir das conversas.
- `ciel memory` para guardar notas locais por projeto e `ciel prompt --memory`
  para incluir uma nota selecionada na conversa.
- `ciel_map` nos três modos para consultar arquivos, símbolos,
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
- `ciel_delegate` opcional em Implementação para investigar em até duas sessões de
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
- O Ciel monta as [instruções internas](docs/ciel.md#modos-e-contexto) em inglês
  por modo, família e ferramentas disponíveis. Os diálogos locais usam português
  e o modelo recebe a orientação de seguir o idioma do usuário. Nos [18 cenários
  offline](TESTING.md#prompts-de-sistema), o total de caracteres caiu 20,7%.
- Análise e Planejamento ativam `ls`, `find` e `grep`. Antes, sem o shell, o agente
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
- As seções do prompt passam a se chamar `ciel-mode`, `ciel-model-instructions`
  e `ciel-map`. As entradas gravadas no ramo mantêm os tipos anteriores.
- `/ciel modo` aceita também `planejamento` e `implementacao`. Um nome
  desconhecido em `CIEL_EXECUTOR` impede o início da sessão.
- O mapa liga módulos declarados em `mod a { … }`, caminhos `super::`, grupos
  `use crate::{a, b}` e as raízes de `src/bin`, `examples`, `tests` e `benches`.
  Índices existentes reprocessam os arquivos Rust na próxima consulta.
- A CI instala Go e Rust pelas versões fixadas no checkout.

### Fixed

- A política Bash agora pede aprovação em 14 casos antes liberados, incluindo
  execução indireta, alterações em árvores de trabalho Git e operações com
  `find -exec`, `rsync --delete` e extração de arquivos.
- A política protege o perfil padrão `~/.ciel/agent/` mesmo quando a sessão
  usa outro perfil via `--agent-dir` ou `CIEL_CODING_AGENT_DIR`.
- `make test-contract` funciona após o build da CLI sem `packages/env/dist`.
- A consulta do catálogo informa `pi-version` explicitamente, preservando a
  identificação do Ciel e a seleção de modelos compatíveis.
- O runtime rejeita colisões com seções internas do prompt e só indica vias de
  descoberta MCP disponíveis. Arquivos de instrução ausentes ou vazios geram
  um diagnóstico com o caminho.
- O diálogo filtrado do digest omite notas do projeto com os prefixos em
  português e inglês, inclusive nas conversas anteriores à mudança.
- Pedidos ao executor e ao mapa têm prazo de 150 s, exceto processos, que usam
  o prazo próprio. Binário ausente, falha de inicialização e conexão travada
  geram mensagens distintas, com o erro do processo quando houver.
  `ciel-map` termina com código de erro quando não consegue abrir o índice.
- Chamadas de `ciel_delegate` levam o ID da chamada pai à política, às extensões
  e aos eventos RPC. Tarefas que param por orçamento não marcam o lote como erro.
- A seção MCP ignora ferramentas ocultas, que o modelo não pode chamar.
- `npm run investigate` encontra processos remanescentes pelo ambiente da
  execução e, com `--live`, interrompe a execução ao atingir o limite em USD.
- Após atualizar, recompile com `make ciel`: um `ciel-policy` anterior a
  `reasonCode` bloqueia todas as chamadas em revisão.

### Removed

- Aplicativos p2, p2-mac, p4, p4-mac e p4-windows; Chord, Durable, Evals,
  cliente remoto de Env, reservas Go `agent`, `provider`, `subagent` e `tui`
  e automações de distribuição, publicação e releases herdadas.
- Scripts de publicação e de compatibilidade com versões publicadas do Pi
  (`release-packages`, `check:released-changelogs`, `check:model-catalog-compat`,
  `auto-pi.sh`), os fluxos de triagem do Pi e o modelo de issue de pacotes do pi.dev.
