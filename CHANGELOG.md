# Changelog do Ciel

Mudanças do fork desde o [Pi 1.10.0](https://github.com/earendil-works/pi/commit/026b82d03).
O Ciel é executado a partir do código-fonte. `ciel --version` ainda mostra a
versão do pacote interno, não uma versão publicada do fork.

## [Unreleased]

### Breaking Changes

- O `Makefile` saiu. As tarefas são scripts npm, executados por
  [`scripts/tasks.mjs`](scripts/tasks.mjs): `make ciel` virou `npm run build`,
  `make ciel-offline` virou `build:offline`, `make build` e `make build-executor`
  viraram `build:native`, e `make test-go` virou `test:go`, como os demais testes.
  `npm run build:offline` agora inclui Go e Rust; só o TypeScript é `build:ts`.
  `make test` saiu; use `npm run verify`. [Decisão](docs/decisoes/011-tarefas-em-node.md).
- Clientes RPC devem tratar `method: "approval"` pelo `id` e `toolName` e
  responder com `decision: "approve"` ou `"refuse"`. A seleção por texto não
  autoriza chamadas. Veja os [exemplos de diálogo](packages/coding-agent/docs/rpc-extension-ui.md#approval).
- `ask_question` e `tasklist` devolvem [texto JSON](contracts/README.md#atividade-no-terminal).
  No catálogo web, `mayRequireApproval` substitui `requiresApproval` e indica
  que a política pode exigir revisão conforme os argumentos da chamada.

### Added

- `npm run toolchain` bloqueia a compilação e os testes com Go, Rust, Node, npm ou módulos
  fora das [versões fixadas](docs/testes.md#versões-fixadas).
- `npm run toolchain:review` confere se as versões fixadas são as atuais. A revisão vale
  30 dias; depois disso, o push para. Exceções do `npm audit` também vencem.
- `npm run lint` acrescenta staticcheck, Clippy e a ordem dos módulos Go às verificações.
  `npm run verify:cli` o inclui.
- `mise.toml` instala as versões fixadas de Go, Rust e Node com `mise install`.
- `npm run test:dev` testa o modo de desenvolvimento: conversa, ferramentas, aprovações
  e RPC no código-fonte, pelo `scripts/ciel-dev.sh`. `npm run verify:cli` o inclui.
- `ciel-docguard`, o Guardião de Documentação, verifica raiz, links e segredos
  no conteúdo preparado para commit e exige o documento ligado ao código
  alterado, ou uma linha `Docs-Impact` com o motivo. Os hooks `pre-commit`,
  `commit-msg` e `pre-push` e o CI aplicam as regras. Veja as [regras](docs/testes.md#guardião-de-documentação).
- `ciel map` e `ciel_map` ganharam diagnósticos da estrutura: `validate`, `changes`,
  `migration`, `boundaries`, `broken-links`, `broken-imports`, `duplicates`, `cycles`,
  `hotspots` e `coverage`. Eles apontam candidatos e não alteram arquivos.
- `npm run stats:*`, `scan:cleanup` e `bench:edit` analisam sessões locais, procuram
  código sem uso e medem a ferramenta de edição. Veja o [guia de testes](docs/testes.md).
- `ciel_map` ganhou a ação `docs`, que lista os documentos ligados a um arquivo
  ou à sua pasta. `inspect` mostra os links diretos em `documentedBy`.
- CLI Go com `ciel state` para consultar uma sessão em memória e `ciel state
  --continue` para inspecionar a última conversa sem chamar o provedor.
- `ciel prompt` envia vários turnos pelo mesmo processo RPC, permite selecionar
  o modelo, retomar a conversa e emitir eventos JSONL com `--json`.
- Cancelamento com Ctrl+C e prazo por turno. Se o processo parar de responder,
  o cliente encerra a conexão sem reenviar a mensagem.
- `ciel-server` com `GET /healthz` em endereço local e encerramento controlado.
- Avaliador Go por sessão para terminal, impressão e RPC, inclusive sem extensões.
  A aprovação comum vale uma vez; [concessões de diretório](.github/SECURITY.md#confiança-perguntas-e-aprovações)
  podem ser reutilizadas por `write` e `edit` elegíveis no ramo. Recusas acompanham o ramo e podem ser reabertas
  com `/ciel reabrir <id>`.
- [Verificação integrada](docs/testes.md) com provedor simulado, testes de concorrência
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
  A [troca de modo](docs/decisoes/005-transicoes-de-modo.md) aguarda o fim do pedido;
  erros de submissão durante streaming são exibidos sem encerrar a TUI.
- `ciel_consulta` para combinar leituras em JavaScript e `ciel_skill_search`
  para localizar os arquivos das skills pelo nome ou pela tarefa.
- `ciel history` e `ciel metrics` para consultar a árvore e o consumo por
  ramo em um índice SQLite reconstruível a partir das conversas.
- `ciel memory` para guardar notas locais por projeto e `ciel prompt --memory`
  para incluir uma nota selecionada na conversa.
- `ciel_map` nos três modos para consultar arquivos, símbolos,
  dependências, impacto e mudanças entre varreduras locais.
- Webchat React no `ciel-server`, com streaming HTTP/SSE, painel de execução,
  aprovações e retomada das conversas do terminal com modo e modelo por sessão.
- Terminal interativo com finalidade opcional por chamada, estado, duração,
  prévias do mapa e contagem de linhas lidas. As métricas de cada pedido são
  recalculadas ao retomar o ramo ativo.
- Tema embutido `ciel` com a paleta do `docs/ciel.svg`, barra de status
  renderizada pelo próprio editor com régua de contexto, tarefas em árvore,
  agrupamento de leituras/buscas consecutivas, métricas do pedido no transcript
  após cada resposta e autocomplete que agrupa skills na entrada `skill:`.
- `/plano` abre, salva, exporta, revisa e executa planos por projeto. A biblioteca
  fica em `~/.ciel/agent/projects/<hash>/plans/` e a apresentação converte fases
  e tabelas largas em uma leitura compacta no terminal.
- Planejamento salva automaticamente planos estruturados concluídos em sessões
  persistentes. `/plano` recupera o plano do ramo e `/planos` lista a biblioteca
  pessoal do projeto. A exportação para `plan/` continua explícita.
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
  e `/tarefas` consulta a lista do ramo, inclusive após compactação.
- Visualização do Bash em Rust com duração, códigos de saída por etapa e
  acesso ao comando original com **Ctrl+O**. `npm run build:native` requer Cargo.
- `ciel_delegate` opcional em Implementação para investigar em até duas sessões de
  leitura simultâneas. O pai registra o lote, as respostas e o consumo.
- `ciel_map` reconhece declarações de módulos Rust como `mod text;` e mostra
  os arquivos na ordem do caminho encontrado por `trace`.
- `npm run verify:cli` verifica a CLI sem instalar a web. `npm run investigate`
  compara leituras, mapa e delegação em [14 sessões offline](docs/testes.md#ensaio-da-fase-7).
  O modo `--live` exige perfil temporário, modelo, esforço, prazo e limiar de custo verificado durante e entre sessões.

- `/model` oferece `gpt-6.3-astra-fast` em OpenAI e OpenAI Codex. A opção
  solicita processamento prioritário com os níveis de raciocínio do Astra.
- `tasklist` ganhou `add` e `update` para alterar uma tarefa por vez. `clear`
  reinicia a numeração em `#1` sem apagar o histórico. `ciel metrics` separa
  as tarefas de listas diferentes mesmo quando têm o mesmo número.

### Changed

- `tasklist` numera as tarefas e resume cada atualização em português. O painel
  destaca as pendências e atenua as concluídas. `/tarefas` abre a lista completa
  do ramo; Ctrl+O expande a lista de uma chamada anterior.
- As versões fixadas passam a Node 24.24.0 e npm 11.21.3. Rode `nvm install 24.24.0`
  ou `mise install` e depois `npm ci --ignore-scripts`.
- O código Go fica em `go/` e o Rust em um único workspace, `rust/`. Os modelos da
  exportação HTML passam para `go/internal/exporthtml`, usados por Go e TypeScript.
- Os executáveis saem em `bin/` e os intermediários em `build/`, no lugar de
  `.artifacts/`. Após atualizar, rode `npm run build`, refaça o link global para
  `bin/ciel` e reinicie as sessões abertas.
- `npm run docs-guard` verifica o disco por padrão, bloqueia entradas não permitidas na
  raiz e fontes `.go` ou `.rs` fora de `go/` e `rust/`. `npm run docs-guard pre-commit` verifica o índice.
- O `AGENTS.md` e o Guardian baseiam o staging no escopo autorizado pelo usuário, sem
  supor qual sessão alterou cada arquivo.
- O CI não testa mais a web, que está pausada. `npm run test:web` continua disponível.
- O CI só faz a [compilação final](docs/testes.md#bloqueio-no-ci) depois de testes, análise
  estática e auditorias passarem, com o catálogo de modelos que foi testado.
- `AGENTS.md` declara o Ciel, seus protocolos e políticas e reúne as regras do Pi
  em uma seção. As regras dos workers do Vitest passaram para o [guia de testes](docs/testes.md#workers-do-vitest).
- `/digest` salva o HTML na pasta do projeto no perfil, e não mais no diretório
  de trabalho. `ciel digest --dir` e `/export` não mudam.
- Os guias saíram da raiz: [testes](docs/testes.md) e [roteiro](docs/roteiro.md)
  em `docs/`; [contribuição](.github/CONTRIBUTING.md) e
  [segurança](.github/SECURITY.md) em `.github/`.
- O README ficou restrito a apresentação, instalação e comandos essenciais. A
  referência completa de uso está em [docs/uso.md](docs/uso.md).
- `npm run build:native` gera a entrada principal em `bin/ciel`. Sem argumentos,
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
  offline](docs/testes.md#prompts-de-sistema), o total de caracteres caiu 20,7%.
- Análise e Planejamento ativam `ls`, `find` e `grep`. Antes, sem o shell, o agente
  ficava só com `read` e não conseguia listar pastas nem buscar no projeto.
- O executor Go/Rust conta e seleciona texto no daemon com `readText`. No
  [ensaio de 8 MiB](docs/testes.md#leitura-e-executor-rust), a mediana caiu de
  25,3 ms para 2,7–3,5 ms. Node continua sendo o padrão.
- O [índice de skills](docs/decisoes/012-ferramentas-e-indice-de-skills.md) mostra
  ao modelo nomes e descrições por padrão. `CIEL_SKILLS_MODE=compact` recupera
  a busca anterior por menção; `native` inclui também os caminhos.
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
- `codemode` faz parte da seleção padrão (Análise e Planejamento usam
  `ciel_consulta`). `--tools -codemode` ou `"defaultTools": ["-codemode"]` o
  retiram. Uma lista de `defaultTools` só com `+nome`/`-nome` ajusta a seleção
  padrão sem desligar `ask_question`, `tasklist`, `ciel_map` e `codemode`.
- O prompt de sistema segue a estrutura do oh-my-pi: política de ferramentas
  (entrada direta, leituras agrupadas, sem exploração às cegas), entrega
  (só o observado, sem stubs) e, em Implementação, verificação conforme o tipo
  de mudança. O `AGENTS.md` do projeto vai para o fim do prompt e o preâmbulo
  identifica o assistente do Ciel.
- O `overview` do mapa agrupa por workspace e mostra `files`, `lines` e `assets`.
  Só `overview` e `inspect` repetem os totais.
- As skills do checkout ficam em `.ciel/skills`. `ciel_skill_search` entende
  `teste`, relaciona `test` a `testing` e descarta resultados só por descrição
  quando algum nome casa com o pedido.
- `npm run build:native` coloca o daemon Rust de produção em `bin/pi-env`.
  O executor e o mapa usam esse binário local pelo comando `serve`.
- A política exige uma aprovação por `git push` identificado, inclusive com
  `--force-with-lease`, e por `git commit --amend` ou `-a`. Um `git commit`
  comum não pergunta. Envie operações que pedem aprovação separadamente.
- A política lê o script chamado por `bash`/`sh` e o avalia como Bash. Um passo
  não verificável pede aprovação com arquivo, linha e texto; `bash -n` passa.
  Consultar `core.hooksPath` ou apontá-lo para os hooks do projeto não conta
  mais como pular hooks.
  Sem interface de aprovação, a execução é bloqueada. Após recompilar, reinicie
  a CLI para carregar o novo avaliador.
- O HTML do digest usa a paleta `ciel`. Na exportação HTML, ferramentas com
  fundo transparente no terminal recebem um fundo visível.
- `CIEL_GO_READERS=1` ativa `ciel_history` e `ciel_metrics` na seleção padrão de sessões persistentes. Se o manifesto falhar, a CLI avisa e continua sem os leitores.
- Conversas novas já começam com `grep`, `find` e `ls` em Implementação.
  `--continue` mantém a seleção do ramo; use `/tools` para ajustá-la.

### Fixed

- `semver` 7.8.6 corrige uma negação de serviço na leitura de intervalos de versão
  ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)).
- `npm run investigate` volta a passar: dois roteiros liam trechos do README e de
  `state.go` que mudaram de linha.
- O CI entrega o catálogo com o `.manifest.json` aos jobs de teste e compila dentro de
  `go/` para o CodeQL, que não rastreia `go -C go build`.
- O CI remove o filtro Git LFS da máquina do GitHub em todos os jobs que compilam. Com
  ele, `/ciel mudancas` não consulta o estado local e o smoke falhava.
- Dois blocos de teste do OpenRouter foram removidos. Eles citavam `z-ai/glm-4.5v`,
  que saiu do catálogo e quebrava a verificação de tipos no CI.
- `serde_json` 1.0.157 no visualizador Bash e no daemon corrige três falhas de
  segurança (RUSTSEC-2026-0649, 0650 e 0659). O daemon também deixa o `serde`
  1.0.229, retirado do registro, e passa ao 1.0.230.
- `npm run build` e `scripts/ciel-dev.sh` ativam os hooks do Git. Antes, a instalação
  documentada, com `--ignore-scripts`, os deixava desligados.
- O hook de commit não prepara mais trechos deixados fora do commit e aceita
  nomes de arquivo com espaços e acentos.
- A política Bash agora pede aprovação em 14 casos antes liberados, incluindo
  execução indireta, alterações em árvores de trabalho Git e operações com
  `find -exec`, `rsync --delete` e extração de arquivos.
- A política protege o perfil padrão `~/.ciel/agent/` mesmo quando a sessão
  usa outro perfil via `--agent-dir` ou `CIEL_CODING_AGENT_DIR`.
- `npm run test:contract` funciona após o build da CLI sem `packages/env/dist`.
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
- Após atualizar, recompile com `npm run build`: um `ciel-policy` anterior a
  `reasonCode` bloqueia todas as chamadas em revisão.
- O índice do mapa não cresce mais com espaço livre: os bancos SQLite usam
  `auto_vacuum` incremental e são convertidos uma vez ao abrir. O índice deste
  checkout caiu de 4,6 MB para 1,15 MB. Imagens, binários, lockfiles e dados
  grandes são listados sem leitura e saem dos totais de código. Isso também
  vale para os catálogos MCP de `lab/catalog/*.json`, mesmo os de até 256 KiB.
  Cada varredura
  guarda as contagens e até 200 caminhos; varreduras antigas são resumidas.
- Ao voltar para Implementação, o prompt informa o modo ativo em vez de apenas
  retirar as instruções de leitura. No webchat, escolher o modelo de uma nova
  conversa preserva o modo selecionado.
- Recompilar a CLI não apaga os módulos que sessões abertas ainda podem
  carregar. A remoção fica para a limpeza explícita do build.

### Removed

- Scripts de estatística, migração e reprodução herdados do Pi, sem uso no
  Ciel, e a pasta `.pi/`. Os prompts `/is`, `/pr`, `/wr`, `/dup`, `/deslop` e
  `/sa` agora ficam em `.ciel/prompts/` e são carregados neste repositório.
  Os [nove pacotes herdados](docs/arquitetura/runtime-pi.md#pacotes-herdados) continuam necessários.
- Aplicativos p2, p2-mac, p4, p4-mac e p4-windows; Chord, Durable, Evals,
  cliente remoto de Env, reservas Go `agent`, `provider`, `subagent` e `tui`
  e automações de distribuição, publicação e releases herdadas.
- Scripts de publicação e de compatibilidade com versões publicadas do Pi
  (`release-packages`, `check:released-changelogs`, `check:model-catalog-compat`,
  `auto-pi.sh`), os fluxos de triagem do Pi e o modelo de issue de pacotes do pi.dev.
- O daemon local não inclui mais o agente Radius, a instalação do serviço,
  o encaminhamento de portas, o modo HTTP nem os pseudoterminais comuns ou
  persistentes. A operação `process` continua disponível para programas que
  se comunicam por entrada e saída padrão.
- A extensão embutida `todo` e o comando `/todos` saíram. Use `tasklist` e
  `/tarefas` para trabalhar com uma única lista por ramo.
