# Arquitetura e evolução do Ciel

O Ciel parte do Pi 1.10.0, revisão `026b82d03`. O número apresentado pela CLI
ainda acompanha a versão dos pacotes internos. O projeto é aberto, para uso
pessoal no Linux a partir do checkout compilado. Os instaladores e pacotes
publicados pelo Pi instalam o Pi.

```sh
npm ci --ignore-scripts
npm run build
bin/ciel
```

```text
Go → terminal/print ou RPC → AgentSession → JSONL → histórico e métricas Go
                              ├─ política Go
                              ├─ mapa ou executor Go → pi-env Rust
                              └─ análise breve do Bash → ciel-bash-view Rust
```

O [manifesto](../package.json) lista os oito pacotes do runtime: `coding-agent`,
`agent`, `ai`, `tui`, `schema`, `telemetry`, `mcp` e `codemode`. O [executor de tarefas](../scripts/tasks.mjs)
também prepara o [daemon de Env](../rust/crates/env/), que fornece inventário,
monitoramento e operações nativas. Env é privado; o suporte TypeScript testa o protocolo.
Os exemplos `with-deps` e `custom-provider-anthropic` participam da verificação de tipos;
`gondolin` fica fora dela e requer instalação separada.

O [SDK](../packages/coding-agent/src/core/sdk.ts) monta a sessão. Só a
[AgentSession](../packages/coding-agent/src/core/session/agent-session.ts) coordena a gravação
do JSONL via `SessionManager`. [State](../go/internal/session/state.go) é a visão pública
para clientes Go. Política, mapa e executor iniciam sob demanda e podem sobreviver
à chamada. [ciel-bash-view](../packages/coding-agent/src/core/execution/bash-view.ts) termina
após analisar o script. [Testes e medições](testes.md) · [Próxima tarefa](roteiro.md).

O [índice por componente](arquitetura/README.md) liga implementação, testes e
[decisões](decisoes/README.md). O [inventário histórico](auditoria-documental.md)
distingue entregas, alternativas e pendências.

### Leitores Go opcionais

Com `CIEL_GO_READERS=1`, ao criar uma sessão persistente com ferramentas nativas,
`AgentSession` lê e valida o manifesto uma vez. Registra `ciel_history` e
`ciel_metrics` e os inclui na seleção padrão com `read`, sem sobrescrever
exclusões ou reativar leitores removidos no ramo. O Ciel reutiliza a seleção
do Pi e a política Go continua independente. O manifesto não é
um cliente RPC. Ao contrário da conexão do executor, a consulta invoca o binário
local. Veja [ativação e limites](arquitetura/ferramentas-nativas.md) e a
[decisão de manter o experimento](decisoes/003-leitores-go.md).

## Caminho de execução

`go/cmd/ciel` é a entrada principal. Sem argumentos ou com opções como `--model`,
o binário Go inicia a CLI indicada por `bin.ciel` no manifesto do checkout,
com o mesmo terminal, ambiente e diretório. `state` e `prompt` usam o cliente
RPC em Go. `--help` e `--version` são tratados pelo próprio binário.

Na interface TypeScript, `packages/coding-agent/src/cli.ts` chama `main.ts`.
`config.ts` lê `piConfig` do manifesto e resolve caminhos no momento do uso,
inclusive depois de `--agent-dir`. `ModelRuntime` registra provedores e resolve
credenciais. `AgentSession` reúne ferramentas, mensagens, eventos e persistência
para o terminal, o modo de impressão e o RPC.

Os pacotes `packages/ai`, `packages/agent` e `packages/tui` são compilados
localmente. Os nomes `@earendil-works/*` evitam alterar o grafo de imports
durante a migração. O nome npm interno também é o de um pacote publicado pelo
Pi. Por isso, o Ciel bloqueia a atualização automática via npm desse pacote.

Para preparar a CLI, `npm run build` compila Go, `ciel-bash-view` e `pi-env`,
obtém os catálogos e monta os oito pacotes TypeScript necessários, incluindo
os recursos do visualizador HTML usado pelo digest. `npm run build:offline`
reutiliza catálogos locais. Não há canal de distribuição do Ciel. O catálogo
remoto de modelos e o visualizador de `/share` ainda usam serviços do Pi por
padrão. Ao consultar o catálogo, o Ciel mantém sua identificação no
`User-Agent` e informa a versão compatível do Pi em `pi-version`. Veja a
[comparação dos builds e do tamanho do checkout](testes.md#base-reduzida).

Para quem já configurou um manifesto próprio, `CIEL_VERSION_URL` aceita
`version` e, opcionalmente, `packageName` e `note`. `CIEL_SKIP_VERSION_CHECK=1`
desliga as consultas automáticas. A execução de uma atualização personalizada
depende de `CIEL_SELF_UPDATE_COMMAND` ou `selfUpdateCommand` no perfil global.

## Evolução por componente

O Ciel estende a TUI, o ciclo do agente e os provedores do Pi em TypeScript
sobre Node.js. A sessão coordena também a delegação de tarefas. Go oferece
serviços locais e Rust executa operações nativas. A linguagem de um componente
só muda para resolver uma limitação demonstrada. O [TODO](roteiro.md)
registra as responsabilidades e os critérios de evolução.

```text
Hoje:
  ciel (Go) [--model …] ──> terminal TS ──> sessão TS ──> histórico JSONL
  ciel (Go) state/prompt ── RPC JSONL ──> sessão TS ──> histórico JSONL
                                          ├── JSONL ──> ciel-policy (Go)
                                          ├── stdin/JSON ──> ciel-bash-view (Rust)
                                          ├── binário ──> ciel-map (Go) ──> pi-env (Rust)
                                          └── binário ──> ciel-executor (Go) ──> pi-env (Rust)
  ciel (Go) history/metrics/digest ──> índice SQLite derivado do histórico JSONL
  ciel (Go) memory ──> notas SQLite por perfil e diretório
  React ── HTTP/SSE ──> ciel-server (Go) ── RPC JSONL ──> sessão TS
```

O servidor HTTP é opcional. O [cliente Go](../go/internal/rpc/client.go) inicia
um processo Node por sessão ativa. Comandos podem receber respostas fora de
ordem. Como os eventos do agente não têm ID de comando, o cliente mantém
apenas um prompt ativo por sessão e libera o próximo após `agent_settled`
ou a confirmação de que o runtime tratou o pedido sem iniciar um turno.

`AgentSession` continua escrevendo as sessões. Na primeira chamada de ferramenta,
inicia `bin/ciel-policy` por canais privados, sem depender de um processo
Go pai ou do servidor HTTP. O mesmo [adaptador](../packages/coding-agent/src/core/governance/governance.ts)
atende terminal, impressão e RPC. O Go inspeciona o alvo, consulta as recusas do
ramo e consome a resposta uma única vez. O TypeScript mantém a fila de diálogos,
interrompe esperas e grava a decisão na árvore JSONL. Mudar de ramo descarta o
avaliador e as respostas pendentes.

Para `write` e `edit` nativos em sessões persistidas, se o único achado for
`fora-do-projeto`, o Go pode oferecer o diretório pai do alvo canônico e suas
subpastas. Não oferece esse escopo para Bash, caminhos protegidos nem para
diretórios que incluam o perfil, a pasta pessoal ou o diretório de trabalho.
A seleção inicial continua sendo **Negar**.

O ramo guarda referências em `ciel-aprovacao`. O Go confere cada referência
no `approvals.sqlite` privado do projeto, vinculada à sessão, caminho do JSONL
e entrada pai. Só descendentes da concessão a herdam; voltar para antes dela
a torna inativa. Compactar ou retomar não a invalida. Revogar remove o registro
privado compartilhado pelos descendentes. O índice de histórico não é fonte
de autorização e reconstruí-lo não recria permissões.

`/permissions` mostra o escopo e as reutilizações. `/revoke <id>` e
`/revoke all` retiram permissões do ramo. Métricas e digest separam
`approved` (uma vez), `granted`, `reused` e `revoked`, sem incluir o diretório.
Essas decisões não são mensagens para o modelo.

Um script chamado por `bash`, `sh`, `dash`, `zsh` ou `ksh` é lido (até 256 KiB) e
avaliado como se o texto estivesse na chamada. Um passo arriscado do script gera
a pergunta da própria regra, com arquivo e linha no detalhe. Um passo que a
política não consegue verificar, como um caminho em variável, pede aprovação e
mostra o texto da linha. Uma operação proibida continua negada. `-n` só confere
a sintaxe e passa. Entrada padrão, opções além de `-e`, `-u`, `-x`, `-v` e `-n`,
arquivos ausentes ou grandes continuam pedindo aprovação. O conteúdo entra na
chave da decisão, então uma recusa não vale para outra versão do script.
`source`, `.` e a execução direta (`./script.sh`) ainda não são lidos.

Um `git commit` comum não pede aprovação: ele só registra o que foi preparado e
pode ser desfeito localmente. `--amend` e `-a`/`--all` pedem, assim como todo
`git push`. Consultar `core.hooksPath` (`git config --get`) e apontá-lo para os
hooks do projeto (o diretório configurado, `.husky` ou `.husky/_`) não contam
como pular hooks.

Duas variantes opcionais estendem a mesma política, sem registrar ferramentas
ou carregar plugins. `CIEL_PERMISSION_GATE=1` exige aprovação para remoção
recursiva no Bash (inclusive `rm -r` sem `-f`) e para tornar um alvo gravável
por todos: `chmod` com modo `777`/`0777` ou simbólico (`a+w`, `o+w`, `+w`) e
`install -m`/`mkdir -m` com esses modos. `chown` não dispara mais o portão.
O parser inspeciona comandos, não texto citado. `sudo` no Bash continua negado:
a variante nunca reduz uma recusa a uma pergunta. A fila usa a aprovação do
Guardian, inclusive em RPC. Sem interface, a operação não é executada.

`CIEL_PROTECTED_PATHS=1` protege os componentes de caminho `.git`,
`node_modules`, `.envrc` e os arquivos de ambiente, em que `env` aparece como
palavra inteira depois de um ponto (`.env`, `.env.local`, `prod.env`,
`app.env.local`, `config.env.json`). Ficam liberados os modelos (`.example`,
`.sample`, `.template`) e o código que carrega variáveis (`config.env.ts`,
`load.env.js`, `.py`, `.go`, `.sh`…). A regra foi calibrada com o Gemini
Decision e é a mesma em Go e TypeScript. Nega `write`, `edit` e a remoção, e também toda origem de escrita
do Bash (redirecionamento, `cp`, `mv`, `tee`, `sed -i`) e as mutações MCP
reconhecidas, conferindo também o destino real de links. Não é um isolamento do
sistema de arquivos: essa regra não inspeciona scripts arbitrários. Sem as
variáveis, continua valendo a política original.

### Comandos e controles opcionais da sessão

Em uma conversa nova, a [seleção inicial](../packages/coding-agent/src/core/settings/settings-defaults.ts)
inclui `read`, `bash`, `edit`, `write`, `grep`, `find` e `ls`. Para retirar as
três últimas em Implementação sem substituir o restante da seleção, use
`"defaultTools": ["-grep", "-find", "-ls"]` nas [configurações](../packages/coding-agent/docs/settings.md#tools).
`--continue` restaura as ferramentas já declaradas no ramo. Em conversas
anteriores à mudança, ative as que faltarem em `/tools`.

`/tools` abre a lista pesquisável de ferramentas em Implementação no terminal.
Enter alterna o item, Esc fecha. A escolha entra no ramo como `ciel-tools`,
vale para o próximo turno e é recuperada ao reabrir ou navegar na árvore.
Apenas ferramentas registradas e elegíveis aparecem. Em Análise, Planejamento,
impressão ou RPC, o comando só consulta a seleção. Desativar a declaração de
uma ferramenta não substitui a política de segurança do Guardian.

As três variantes abaixo ficam desligadas por padrão. Não exigem plugins.

- `CIEL_CONFIRM_DESTRUCTIVE=1`: pede confirmação antes de uma nova sessão,
  de trocar ou importar uma sessão quando o ramo atual contém mensagens do
  usuário e de criar um fork. Sem interface mantém o comportamento original.
- `CIEL_GIT_CHECKPOINT=1`: a partir de qualquer subdiretório (resolve a raiz do
  repositório), captura o estado anterior a cada mensagem de usuário na sessão
  viva, lendo pelo executor. Um fork antes dessa mensagem oferece restauração por
  arquivo e pode ser abortado (Esc) sem prender a sessão. As escritas da
  restauração passam pela política Go e pelo executor, inclusive recriando
  arquivos cujo diretório foi removido. Preserva o índice real e não inclui
  arquivos não rastreados, links, perfis, `.env` ou `node_modules`. Uma troca de
  HEAD, ramo ou índice impede a restauração. Uma falha de captura avisa uma vez e
  segue. Limites: 16 MiB por arquivo, 64 MiB por captura. A sessão conserva até 64
  capturas ou 128 MiB de conteúdo, descartando primeiro as mais antigas. A
  restauração de vários arquivos não é atômica. Não usa `git stash`.
- `CIEL_GIT_MERGE_AND_RESOLVE=1`: com Bash nativo ativo, ao fim de um pedido
  concluído, consulta o upstream se a árvore estiver limpa. O `git fetch` e o
  `git merge` passam pela política Go (revistos como uma chamada de Bash) e rodam
  pelo executor, com hooks e fsmonitor desligados e `GIT_SSH_COMMAND=ssh -o
  BatchMode=yes`. Pede confirmação separada para fetch e merge sem commit; um
  avanço rápido usa `git merge --ff-only`, com texto de confirmação próprio. Com
  `CIEL_PROTECTED_PATHS=1`, mudanças recebidas em caminhos protegidos impedem o
  merge. Um merge pendente dispensa nova busca. Abortar não mata um merge já
  iniciado; uma falha roda `git merge --abort`. Com confirmação envia ao modelo
  uma única continuação com arquivos e intervalos de conflito por pedido. O
  usuário revisa o índice e finaliza o merge; não há commit ou push automático.

Os fluxos Git exigem Implementação, projeto confiável e terminal ou RPC
interativo local. Não executam na impressão, no RPC headless ou no cliente web.

### Modos e contexto

O terminal, a impressão e o RPC usam as mesmas [instruções internas](../packages/coding-agent/prompts/).
O Ciel escreve essas instruções em inglês e os controles locais em português.
Arquivos, notas, respostas do usuário e conteúdo de terceiros conservam o
idioma original.

O modelo não deduz o idioma pelo texto do pedido. A seção `environment`
informa, a cada requisição, o idioma do sistema, a data local, o sistema
operacional e o shell da ferramenta `bash`:

```text
Idioma do usuário: português (Brasil)
Data: 2026-12-20
Sistema: Linux, shell /bin/bash
```

O idioma vem da primeira variável preenchida entre `LC_ALL`, `LC_MESSAGES` e
`LANG`. Com `C`, `POSIX` ou um valor inválido, a linha não aparece. Para usar
outro idioma só no Ciel, abra com `LC_ALL=en_US.UTF-8 ciel`. A sessão reenvia a
seção só quando o texto muda, como na virada do dia. O conteúdo está em
[`environment.ts`](../packages/coding-agent/src/core/prompts/environment.ts).

| Origem | O que fornece |
| --- | --- |
| [core](../packages/coding-agent/prompts/core/) | `tool-policy`: entrada direta, leituras agrupadas, sem exploração às cegas nem releitura. `delivery`: só o que foi observado, sem stubs, falha de verificação não é bloqueio. `communication`: respostas que começam pelo resultado, sem traduzir código, caminhos e citações. |
| [modes](../packages/coding-agent/prompts/modes/) | Análise (`ask`) explica sem executar nada para confirmar; Planejamento (`plan`) entrega um plano na conversa; Implementação (`build`) segue as convenções, edita e verifica conforme o tipo de mudança: estática para mudanças sem efeito de comportamento, testes do que mudou e de quem consome, cada caso pedido depois da última edição. |
| [models](../packages/coding-agent/prompts/models/) | Complemento por família quando habilitado e reconhecido. |
| [policy](../packages/coding-agent/prompts/policy/) | Como reagir a bloqueios. A [política Go](../go/internal/policy/policy.go) decide se a chamada pode prosseguir. |
| [tools](../packages/coding-agent/prompts/tools/) | Uso de scripts e exemplo do mapa quando disponíveis. Cada ferramenta define seu próprio esquema, descrição e orientações específicas. |

O [carregador](../packages/coding-agent/src/core/prompts/loader.ts) lê cada recurso
usado uma vez por pedido. A sequência de ferramentas e as mensagens enfileiradas
do mesmo pedido mantêm esse texto; o pedido seguinte incorpora edições. Um arquivo ausente
ou vazio gera um erro com o caminho. Esses arquivos não viram comandos
[`/nome`](../packages/coding-agent/docs/prompt-templates.md).

1. `--system-prompt` prevalece sobre `.ciel/SYSTEM.md` de um projeto confiável
   e, por último, `SYSTEM.md` do perfil. Um prompt personalizado substitui o
   padrão e os complementos por família. As restrições de modo continuam ativas.
2. `--append-system-prompt` escolhe os suplementos explicitamente. Sem essa opção,
   `APPEND_SYSTEM.md` segue a mesma prioridade entre projeto e perfil. O suplemento,
   os arquivos de contexto e as skills elegíveis continuam em seções próprias.
3. O [compositor](../packages/coding-agent/src/core/prompts/system-prompt.ts) usa as
   ferramentas declaradas no pedido. As seções do Ciel vêm primeiro; suplemento,
   skills e as instruções do projeto (`AGENTS.md`) vêm por último, o que mantém as
   regras do harness à frente e o mesmo prefixo em cache entre projetos. O preâmbulo
   identifica o assistente como o do Ciel: com OAuth da Anthropic, o provedor antepõe
   uma linha de produto própria, que descreve só a conexão. A sessão rejeita colisões com as seções
   internas, inclusive `ciel` e `ciel-*` (`ciel-mode`, `ciel-model-instructions`,
   `ciel-codemode` e `ciel-map`). Uma extensão pode substituir explicitamente
   o texto enviado ao provedor em `before_agent_start`. A árvore mantém as
   diferenças entre seções, sem gravar essa substituição.

O [estado do ramo](../packages/coding-agent/src/core/session/modes/ciel-mode.ts) controla
o modo e as instruções por família. A sessão mantém a seleção de ferramentas
de Implementação no JSONL e filtra as declarações enviadas ao provedor. Por exemplo,
ao passar para Planejamento, `read` continua disponível e `write` deixa de ser anunciada. Uma tentativa de
`write` ainda passa pela política Go e é bloqueada sem diálogo. Ao voltar
para Implementação, `write` reaparece mesmo após reiniciar o processo.

`/ask`, `/plan` e `/build` trocam o modo no terminal, na impressão e no RPC.
Não aceitam argumento. Repetir o modo atual não grava entrada. `/mode` mostra
o modo ativo e a troca pendente sem alterar a escolha. O [catálogo de comandos](../packages/coding-agent/src/core/terminal/slash-commands.ts)
reúne as descrições e as sugestões de argumentos. A sessão reconhece os comandos
locais também durante uma resposta ou compactação, sem enfileirá-los para o modelo.
O servidor web usa `request_ciel_mode` e mantém `analise` no contrato HTTP.

`AgentSession` mantém `cielMode` ativo e no máximo um `pendingCielMode` em memória.
A troca ocorre antes de notificar os observadores de `agent_settled`, não em
`turn_end` ou `agent_end`. Assim, as continuações, delegações e novas tentativas
usam o mesmo modo. Operações independentes, como Bash e compactação manual,
também verificam a pendência ao terminar. A sessão só grava `ciel-modo` ao aplicar
a escolha e recalcula as ferramentas a partir da seleção do usuário. Esc mantém
a intenção; encerramento, substituição da sessão e mudança de ramo a descartam.

[`ask_question`](../packages/coding-agent/src/core/tools/ask-question.ts) e
[`tasklist`](../packages/coding-agent/src/core/tools/tasklist.ts) atualizam a conversa
nos três modos. Só o modelo pode chamá-las diretamente. A sessão ativa
as duas por padrão quando o terminal ou o RPC interativo disponibiliza diálogos.
Em impressão e RPC sem interface, `tasklist` exige seleção explícita e não há
`ask_question`. Pular uma pergunta deixa a escolha em aberto. A ferramenta não
grava aprovações. Ambas enviam JSON ao modelo; o [terminal](../packages/coding-agent/src/core/tools/renderers/conversation.ts)
mostra a pergunta, a resposta e o progresso em vez do JSON.

`ask_question` faz uma pergunta (`question` com `options` opcionais) ou um
questionário (`questions` com 2 a 5 itens). Cada opção tem um `label` e uma
`description` opcional, mostrada abaixo do rótulo. O modelo pode indicar uma
única opção por pergunta com `recommended: true`. Ela aparece primeiro, com
`(recomendado)`, sem selecionar pelo usuário. As demais mantêm a ordem. O índice
da resposta segue a ordem exibida e o rótulo volta sem o marcador. Na TUI, uma pergunta com
opções ou um questionário abrem o diálogo inline: o questionário usa uma aba por
pergunta e uma aba de revisão que só envia quando todas têm resposta, avisando
“Sem resposta: …”. “Escrever outra resposta” abre o editor embutido. Sem diálogo
inline (RPC e texto livre), cada pergunta vira um seletor e uma entrada em
sequência. O [renderizador](../packages/coding-agent/src/core/tools/renderers/conversation.ts)
mostra a pergunta e as opções numeradas na chamada e, no resultado, “n. rótulo”,
“(escrita) …” ou “Cancelada”. A ferramenta é exclusiva do modelo e suas
instruções acompanham as declarações ativas no prompt, sem arquivos em
`.ciel/extensions/` nem dependência do catálogo de exemplos.

`reload_runtime` solicita a recarga e encerra a execução do modelo. Após
`agent_settled`, a sessão descarta pedidos cancelados e executa uma única
recarga antes dos próximos prompts pendentes. `/reload-runtime` aciona o mesmo
fluxo manualmente. `/reload` continua disponível no terminal. A recarga atualiza
recursos da sessão; mudanças no código compilado exigem novo build e reinício.

`tasklist` sem argumentos consulta o ramo. Para alterar uma tarefa, envie a
`revision` atual (inicialmente 0) e uma ação. Exemplo para uma lista nova:

```jsonl
{"revision":0,"action":"add","content":"Conferir os links"}
{"revision":1,"action":"update","id":1,"status":"in_progress"}
{"revision":2,"action":"update","id":1,"status":"completed"}
{"revision":3,"action":"clear"}
```

`add` e `update` devolvem ao modelo só a tarefa afetada. `clear` reinicia os IDs
em 1, não a revisão. Para substituir ou reordenar a lista, envie `tasks` sem
`action`, mantendo os IDs existentes e omitindo `id` em novos itens. O limite é
30 tarefas por lista. Remover pendências exige seus IDs em `cancel`, inclusive
em `clear` e `tasks: []`. `blocked` exige `blockReason` ou `blockedBy`.
Para concluir, passe por `in_progress`. O [motor Go](../go/internal/tasklist/README.md) valida a
alteração via `ciel-executor --tasklist` sem iniciar o daemon Rust. Execute
`npm run build:native` antes de usar os fontes TypeScript diretamente.

O último resultado válido nos ancestrais do ramo guarda o estado no JSONL,
mesmo antes de uma compactação. Listas antigas recebem IDs pela ordem original.
Com a ferramenta ativa, a sessão acrescenta um lembrete interno `ciel-tasks`
quando muda o resumo de revisão, progresso, IDs, estados e dependências.
O lembrete não contém o texto das tarefas. Ao encerrar o trabalho, um novo
aviso encerra o lembrete sem reescrever o histórico. Na conversa, o renderizador
mostra a tarefa incluída ou editada. Em lote, exibe os cancelamentos e até três
tarefas com o horário de atualização mais recente. Ctrl+O expande a lista gravada
naquela chamada. `/tasks` consulta o estado atual do ramo sem chamar o modelo:
abre uma lista rolável no terminal e publica o resumo em impressão e RPC.

O rodapé acompanha cada turno: mostra a fase, os caracteres de raciocínio
ou escrita recebidos e o tempo desde o início da execução. `+~` estima um
token a cada quatro caracteres até chegar o consumo registrado. Com ferramentas
em paralelo, mostra a mais recente ainda ativa e quantas outras estão abertas.
O relógio do Bash desconta a espera por aprovação. Após 45 s sem atualização
do modelo, o terminal avisa sem cancelar o pedido. `CIEL_STALL_WARN_MS` ajusta
esse intervalo em milissegundos; `0` desativa o aviso. Enquanto o pedido roda,
o rodapé também mostra chamadas concluídas, erros, custo e ferramentas
(`Request: 3 calls · $0.038 · bash ×3`). Ao terminar, a linha de métricas do
transcript assume esse resumo, com a mesma contagem. Confirmações de ajustes e
de cópia, como `Thinking level: high`, ocupam o lugar do status por 4 s e não
entram no transcript. Com um rodapé de extensão, elas continuam no transcript.

O `AgentSession` mede cada run em [`run-trace.ts`](../packages/coding-agent/src/core/diagnostics/run-trace.ts),
igual no terminal, em `-p` e no RPC. Uma requisição começa no `onPayload` do
provedor, ou no início da resposta quando o provedor não o chama, e termina no
`message_end` do assistente. Um novo `onPayload` com uma requisição aberta a
fecha como `superseded` e conta um retry. Os provedores repetem 429 e 5xx
dentro do mesmo payload e só avisam pelo status no `onResponse`: cada status de
erro seguido de outra resposta conta como `httpRetries` da requisição e entra
em `retries`; o TTFB dessas requisições inclui a espera entre tentativas. Um
run que termina com `willRetry` (retry automático da sessão) fica marcado, e o
run seguinte guarda em `sessionRetries` quantas tentativas o antecederam. O
aquecimento de cache usa só os ganchos de extensão, então não entra no trace. Cada `message_update` conta como
pedaço do stream: o primeiro dá o TTFB, e o maior intervalo entre eles, o gap.
Um intervalo de pelo menos `CIEL_STALL_WARN_MS` conta como travamento quando
termina, sem timer. No `agent_end`, o resumo vira a entrada oculta
`ciel-run-trace`, que não chega ao modelo. O detalhe vai para
`<sessão>.trace.ndjson`, e `CIEL_TRACE_PAYLOAD=1` acrescenta
`<sessão>.payload.ndjson`. A extensão não é `.jsonl` porque as listagens de
sessão e o índice Go leem todo `*.jsonl` da pasta como sessão. Sessões em
memória gravam só o resumo. Uma falha de gravação é avisada uma vez em `stderr`
e não interrompe o run. `/trace` mostra o último run, e
`npm run trace` lê o arquivo de detalhe.

O resumo também mede edições sem verificação. `codeEdits` conta os `edit` e
`write` concluídos, exceto em documentos (`.md`, `.txt` e similares).
`uncheckedEdit` é `true` quando nenhum comando de verificação começou depois da
última edição: testes, builds, linters ou a execução de um script. Uma
verificação que falha conta; uma bloqueada antes de executar, não. Um run
repetido pela sessão herda a pendência do anterior, então desconsidere os que
têm `willRetry`. É uma heurística só para medir: não avisa o modelo, não
interrompe, não vê arquivos alterados pelo shell e não sabe se o comando cobre
a edição.

`/instructions on|off|status` controla os complementos por ramo. O status
mostra modelo, modo, família, variante e arquivos ativos. O último segmento do ID
do modelo determina o perfil, inclusive em gateways. Claude 5+ e GPT 6+ usam
`models/gpt.md` seguido de `models/gpt-astra.md` (rodapé: `instructions: advanced`).
Versões anteriores usam apenas `models/claude.md` ou `models/gpt.md`.
Sem geração explícita vale o perfil da família, exceto GPT Astra, que mantém
os dois arquivos. Um alias `latest` não informa a geração. Qwen, GLM e DeepSeek compartilham
`models/open-reasoning.md`. Kimi e modelos desconhecidos não recebem complemento.
O prompt personalizado e `off` suprimem os perfis. A troca de modelo substitui
a seção inteira. Veja a [auditoria e os critérios de avaliação](perfis-de-modelo.md).
Quando CodeMode está ativo, o prompt sugere comparar arquivos e filtrar
resultados no script. Para uma consulta simples, a chamada direta pode bastar.
Com `ciel_map` disponível, um exemplo mostra como consultar consumidores e
usar `nextOffset` em `codemode` (Implementação) ou `ciel_consulta` (Análise e Planejamento).
O catálogo MCP indica a via ativa de descoberta (`codemode` ou `tool_search`)
e sai do prompt quando nenhuma das duas está disponível.
O modelo escolhe a estratégia. `CodeMode` faz parte da seleção padrão do Ciel;
`--tools -codemode` o retira. `CIEL_CODEMODE_PROMPT=0` desliga só os
complementos `ciel-codemode` e `ciel-map`; a seção `codemode` da extensão
continua enquanto a ferramenta estiver ativa.

O terminal resume as skills descobertas em uma linha. Expanda com **Ctrl+O**
ou use `--verbose` para ver os caminhos. Com `ciel_skill_search` disponível
diretamente e `read` ou `bash` ativo, o [padrão](../packages/coding-agent/src/core/tools/ciel-skills.ts)
é `contextual`: o sistema mantém uma orientação fixa de busca. A sessão envia
até três nomes e descrições curtas em mensagem interna, sem caminhos nem
conteúdo dos arquivos. A seleção prioriza nomes explícitos e depois compara
palavras do pedido com nomes e descrições. Pode não haver sugestão.
Sugestões iguais à última não são reenviadas. A escolha cabe ao modelo.
A busca ignora acentos, reconhece termos como “segurança” e devolve até cinco
resultados com descrição e caminho. A escolha depende da tarefa.
`disable-model-invocation: true` reserva a skill para uso explícito com `/skill:nome`.

A [ajuda da CLI TypeScript](../packages/coding-agent/src/cli/args.ts) lista os
valores de `CIEL_SKILLS_MODE` e identifica `contextual` como padrão. Para
consultá-la após o build, use `node packages/coding-agent/dist/bundle/cli.js --help`.
Use `CIEL_SKILLS_MODE=index ciel` para incluir todos os nomes e descrições no
sistema, sem caminhos. `CIEL_SKILLS_MODE=compact ciel` mantém a
orientação de busca e inclui até três skills citadas pelo nome completo no
pedido. `CIEL_SKILLS_MODE=native ciel` inclui também os caminhos de todas as
skills elegíveis. Com um leitor ativo, o catálogo nativo também é usado quando
a busca direta não está disponível no prompt padrão.

Nos quatro provedores Qwen Token Plan, o runtime [ajusta os níveis](../packages/coding-agent/src/core/models/providers/qwen-levels.ts)
após combinar os catálogos e antes dos ajustes do usuário. O Qwen 3.8 recebe
esforço sem orçamento adicional. GLM 5.2 e DeepSeek V4 Pro e Flash 0731
aceitam orçamento; GLM 5.3 e 5.4 exigem raciocínio ligado. `CIEL_QWEN=0`
desliga os ajustes do fork.

Em `/model`, `openai-codex/gpt-6.3-astra-fast` e `openai/gpt-6.3-astra-fast`
solicitam `gpt-6.3-astra` com `service_tier: "priority"`. A sessão guarda o ID
Fast para a retomada. Os níveis de esforço e os limites são os do Astra do
respectivo provedor. A disponibilidade da prioridade depende da conta.

### TUI e planos

A TUI mantém a implementação TypeScript do Pi. O tema embutido `ciel` aplica a
paleta de `docs/ciel.svg`, com a marca `>_ Ciel`. Como no composer do oh-my-pi,
a borda superior do editor leva a marca e o nome do projeto à esquerda e o modo
à direita, em volta do status de trabalho e da indicação de rolagem; rótulos
sem espaço encolhem (`ciel`) ou saem. A barra de status fica abaixo da caixa,
com medidor proporcional de contexto. Um editor de extensão sem título de borda
mantém marca e modo na barra de status. As
ferramentas aparecem numa caixa, no mesmo padrão dos blocos `.tool-execution` do
export HTML: status, duração e finalidade na borda superior, a chamada acima de
uma régua e o resultado abaixo. O fundo acompanha o estado e permanece depois da
execução: `toolPendingBg` em andamento, `toolSuccessBg` no sucesso e
`toolErrorBg` no erro; o tema `ciel` deixa os três vazios e mostra só a moldura.
Comandos do Bash aparecem com realce de sintaxe. Leituras ou buscas consecutivas
formam uma caixa expansível (`Read (N)` ou `Search (N)`) com o estado do
conjunto. A exibição da sessão
(ferramentas, rodapé, status, métricas e rótulos) usa inglês, e toda dica de
expansão diz `ctrl+o to expand`. Nomes de modo, comandos e diálogos seguem em
português. No transcript, `You` encabeça as mensagens do usuário e `Ciel` as
respostas; o ID do modelo fica só na barra de status, como na maioria das CLIs.
Cada resposta final recebe a linha de
métricas do pedido no transcript, recalculada a partir do ramo ao retomar. O
painel `tasklist` e o histórico da conversa usam a mesma árvore de tarefas.
Durante a execução, o painel mostra até cinco tarefas e o tempo desde a última
atualização da primeira tarefa em andamento. Ao encerrar o turno, mostra até
três tarefas abertas, priorizando as em andamento e as bloqueadas. O cabeçalho
conta os bloqueios; a lista desaparece quando não há pendências. A ordem gravada
não muda. Em `/tasks`, use as setas ou PageUp/PageDown para navegar, Enter para
ver ID, motivo, dependências, tentativas registradas e tempos, e Esc para voltar
ou fechar. As teclas seguem os atalhos configurados. O tempo desde a criação
inclui períodos de espera; não representa tempo de CPU. O painel usa o histórico
do ramo e não executa comandos nem inicia verificações de arquivos.

O autocomplete de `/` mantém as skills agrupadas em `skill:` durante a busca.
Por exemplo, `/mo` sugere `/model` antes da pilha de skills encontradas.
Selecionar a pilha abre `/skill:mo` com a busca preservada. `/skill:` mostra
todas as skills.

No fim de um pedido do usuário em Planejamento, `AgentSession` salva apenas a
resposta final concluída com título e fases numeradas preenchidas. A biblioteca
pessoal fica em `~/.ciel/agent/projects/<hash>/plans/`. A entrada `ciel-plan`
registra o título, caminho e ID da mensagem no ramo. A retomada usa a mensagem,
não o caminho gravado. Falhas geram `ciel_plan_error` sem substituir a resposta.
Sessões em memória não salvam automaticamente.

A apresentação no terminal não altera o Markdown salvo. O runtime grava o plano,
não o modelo. Só `/plans export` grava em `plan/` no projeto. `/plans execute`
pede confirmação, salva o plano se necessário, muda para Implementação e instrui
o modelo a reler o arquivo e usar `tasklist`.

#### Acompanhamento do plano

`/plan` muda para Planejamento sem abrir ou executar um plano. `/plans` lista
os planos salvos e `/plans open [nome]` abre o atual ou o indicado.
A última seção `Plan:` ou `Plano:` da resposta pública final
fornece os passos, um por linha (`1.` ou `1)`): use uma lista simples, a partir
de 1, sem saltos nem repetições; sublistas não viram passos e blocos de código
cercados e o raciocínio não participam.

Ao concluir uma resposta de planejamento, o terminal ou o RPC interativo
oferecem **Stay in plan mode** (continuar em Planejamento), **Revise** (abrir o
editor multilinha) e **Execute** (executar o plano). Sem diálogo, o plano fica
pendente. `/plans status` mostra os
passos sem chamar o modelo e `/plans execute` inicia a Implementação para
executar o plano aprovado. Um novo pedido em Planejamento invalida a proposta
anterior no ramo até surgir outra válida.

A execução conta apenas linhas públicas sem recuo contendo só marcadores
`[DONE:n]`, fora de blocos de código — não há conclusão por texto livre nem
global. O rodapé mostra `mode: build · plan n/m` enquanto o plano é
executado. O painel limita a exibição a cinco passos de até 64 colunas e
`/plans status` conserva a lista completa. Ao concluir todos os passos,
`ciel_plan_complete` carrega os `steps`: a TUI mostra um cartão “Plan complete”
e a impressão, uma linha. Em impressão de texto, a resposta final e
eventuais erros continuam sendo os do assistente.

O JSONL do ramo guarda os passos e a transição para execução. Ao retomar, a
sessão reconstrói o progresso pelas respostas posteriores à transição, inclusive
antes de uma compactação.

### Delegação

Em Implementação, a seleção explícita de `ciel_delegate` registra a
[ferramenta](../packages/coding-agent/src/core/delegation/ciel-delegate.ts) no SDK.
Cada tarefa abre outra `AgentSession` em Análise com histórico em memória.
Ela compartilha o registro de provedores do pai, mas tem ID, modelo,
diretório, ferramentas e limites próprios. O carregador começa vazio para
não executar extensões do projeto ou copiar o contexto do pai.

Dois trabalhadores consomem um lote de até seis tarefas. Cada filho aplica
a política Go e passa as leituras pelos controles do pai. Ao terminar,
libera suas conexões. Só o pai grava o lote no JSONL; a TUI recupera o
progresso final e as respostas desse registro, mesmo com a ferramenta
desativada na retomada. [Contrato e limites](../contracts/README.md#delegação).

No [ensaio local](testes.md#ensaio-da-fase-7), as duas tarefas leram
1.202 caracteres e o pai recebeu 302. O pedido solo leu os mesmos 1.202
caracteres diretamente e terminou antes. Para avaliar a delegação, compare
o trabalho do conjunto e confira os eventos `subagent` em `ciel metrics`.
Habilitar a ferramenta não garante que o modelo a usará.

A variante `--tools +subagent` em Implementação oferece `scout`, `planner`,
`reviewer` e `worker`. O modelo escolhe `agent` + `task`, `tasks` (até oito,
quatro simultâneas) ou `chain` (sequencial; `{previous}` recebe a resposta
anterior). Uma falha interrompe a cadeia. `/implement`, `/scout-and-plan` e
`/implement-and-review` preparam esses fluxos. As definições nativas ficam em
`packages/coding-agent/prompts/subagent/`, não no catálogo de exemplos.

Cada filho usa a sessão em memória e o modelo do pai, ou um modelo do escopo
selecionado no perfil. O `worker` herda ferramentas nativas diretas ativas,
inclusive Bash, escrita e edição. `cwd` define o diretório de trabalho, não
uma sandbox. O pai avalia cada operação no diretório da tarefa com o mesmo
Guardian. Os limites exclusivos de `ciel_delegate` não se aplicam a `subagent`.
Perfis Markdown em `agents/` no diretório do agente substituem os embutidos.
`agentScope: "both"` permite substituições em `.ciel/agents/`; `"project"`
usa só o projeto. Um perfil de projeto não confiável ou de outro diretório
exige confirmação. O filho não carrega plugins nem herda a conversa do pai.

Na TUI, a chamada recolhida mostra o plano (`cadeia (n passos)` ou
`paralelo (n tarefas)`, uma linha por tarefa) e, durante a execução, uma
linha por filho com estado, chamadas, tokens e custo. Expandida, mostra as
últimas cinco ferramentas de cada filho com resumo, a resposta em Markdown
e uma linha `Total` com o uso somado; a falha de um filho aparece uma vez,
sem repetir a resposta. Esses dados de exibição ficam em `details`; o texto
que o modelo lê mantém apenas os campos do [contrato](../contracts/README.md#delegação).

### Histórico e memória

O [índice Go](../go/internal/history/) é atualizado sob demanda. Uma consulta
compara tamanho e data dos arquivos, remove entradas obsoletas e relê só as
sessões novas ou alteradas. `--rebuild` força a releitura. A transação começa
antes de listar os arquivos, para que duas atualizações simultâneas não
publiquem versões em ordem inversa. O leitor usa o tamanho observado no
início; novas linhas entram na próxima consulta. O SQLite é compilado em Go.

Cada entrada herda do pai o turno e a última tentativa de modelo. Se duas
respostas partem da mesma pergunta, uma falha no primeiro ramo não conta
como nova tentativa no segundo. A [projeção de métricas](../go/internal/metrics/)
guarda contadores e eventos junto às entradas, sem copiar as mensagens.
`ciel metrics` inclui tempos em andamento e bloqueado, tentativas, turnos,
chamadas, falhas e custos de tempo por modelo para cada tarefa do ramo.
`task.blocked`, `task.resumed`, `task.completed` e `task.reopened` indicam
transições. `task.unresolved` registra trabalho aberto quando o modelo termina
com `stop`. `task.stalled` sinaliza três rodadas de ferramentas no mesmo pedido
sem atualização daquela tarefa em andamento. Consultar a lista não é progresso.
O Guardian avisa na próxima inferência, sem executar, cancelar ou concluir
trabalho. Esses sinais não provam abandono nem substituem a política.
O [contrato](../contracts/README.md#histórico-local) define o que pode
ser inferido de uma sessão salva.

A [memória](../go/internal/memory/) é independente do índice. O caminho real do
diretório determina o projeto. Isso distingue `a/b` de `a-b`, que produzem
o mesmo nome de pasta de sessões. O Go confere também o `cwd` do cabeçalho
ao indexar e ao anexar uma nota a uma conversa retomada. A nota selecionada
entra como contexto da mensagem do usuário, sem alterar o prompt do sistema.
O diálogo filtrado do digest omite a nota tanto com o prefixo atual
`Project note (context):` quanto com o anterior `Nota do projeto (contexto):`.
O HTML completo ainda contém a mensagem original.

### Resumo do ramo e compactação

A [extensão `/summarize`](../packages/coding-agent/src/extensions/session-summary.ts)
grava o Markdown em uma entrada `custom` do tipo `ciel-session-summary` e o
consumo em `usage` com `kind: session_summary`. O [gerador](../packages/coding-agent/src/core/compaction/session-summary.ts)
segue os ancestrais da entrada ativa até o último resumo válido. Não usa o
último registro do arquivo, que pode pertencer a outro ramo. A posição da
entrada delimita as mensagens novas, sem contador ou arquivo auxiliar.

O resumo não substitui mensagens. `/summarize inject` o inclui apenas na
cópia enviada ao provedor para o próximo pedido. Já `/compact` e
[`/compact-review`](../packages/coding-agent/src/extensions/compaction.ts)
substituem o trecho antigo no contexto do modelo e mantêm as mensagens
recentes na íntegra. O segundo permite editar e confirmar antes de aplicar.
Veja [como retomar a conversa](uso.md#resumo-do-trabalho-atual).

### Session Digest: export para revisão

O `/export` gera a transcrição completa em HTML e **↓ JSONL**. O resumo
para revisão é o `/digest`, que chama o mesmo
[gerador Go](../go/internal/digest/session.go) que `ciel digest`, passando o
diretório do arquivo, o ID da sessão e a entrada selecionada. O HTML fica em
`exports/`, na pasta do projeto no perfil, com acesso só do usuário. Depois de
navegar com `/tree`, essa entrada pode ser diferente da última gravada.

```sh
bin/ciel digest
bin/ciel digest --html --dir .
```

O índice fornece o caminho até a raiz e as métricas. O Go relê o JSONL da
mesma revisão, inclusive os ancestrais anteriores a uma compactação. As
mensagens não entram no SQLite. O relatório conta os pedidos, identifica
o resultado de cada turno e soma uso, custo, ferramentas, erros e decisões.

O `--html` não usa uma tela separada: é o próprio visualizador do `/export`
(mesmo `template.html`, CSS e scripts), com toda a árvore da sessão embutida
e o relatório do ramo selecionado como uma camada extra
([`digest.js`](../go/internal/exporthtml/digest.js)).
A camada acrescenta um painel com as métricas, a lista de turnos com filtros
de falhas e Guardian, marcadores de turno sobre as mensagens e os botões
`↓ Markdown` e `↓ JSON`. Os dois documentos saem prontos do Go — o
navegador nunca reimplementa os filtros, e o `/export` não tem outro gerador
de Markdown. O resumo no terminal continua sem
texto da conversa.

O Guardian, adaptado do `ciel-export`, sinaliza três falhas consecutivas da
mesma ferramenta conhecida e três chamadas diretas consecutivas com os
mesmos argumentos, sem publicar os argumentos. O alerta é retrospectivo e
não interrompe o agente.

Depois de um bloqueio da política, a orientação depende do motivo. Uma operação
proibida não deve ser repetida. Uma chamada que a política não conseguiu
verificar, como um comando dinâmico ou `cd a || cd b`, volta com
`Blocked by Ciel policy (rewrite the call)`, e o Guardian pede que ela seja
reescrita uma vez com comandos literais e caminhos explícitos. Se a mesma
chamada tiver os dois problemas, vale a proibição.

O Markdown baixado preserva o diálogo filtrado do ramo, com referências às
entradas. A última edição de contexto substitui ou omite o texto original.
Para a resposta final, o gerador exige que a última mensagem do assistente
no turno tenha terminado com `stop`. Usa só o texto público, sem
raciocínio, resumos de compactação nem resultados das ferramentas. Os
filtros de credenciais e código são heurísticos; o HTML embute a conversa
sem filtros, como o `/export`. Revise antes de compartilhar ou importar.

#### Export Markdown do OpenCode

```sh
bin/ciel digest export.md > digest.md
```

O [extrator Go](../go/internal/digest/markdown.go) lê o Markdown exportado pelo
OpenCode (`-` para entrada padrão). Funciona localmente, sem modelo, perfil ou
conexão com o Recall. Cada pedido abre uma seção com o número do turno e a
linha original. A última resposta antes do pedido seguinte aparece como
citação. Assim, títulos dentro da conversa não dividem o turno em novas
seções no Recall.

O extrator descarta mensagens intermediárias, chamadas e saídas de ferramentas
e blocos de código delimitados. O formato não marca explicitamente o fim de
`_Thinking:_`; quando não reconhece a separação, o extrator indica a linha
da resposta omitida. Também filtra padrões comuns de credenciais, emails e
caminhos pessoais. Revise o texto livre e as omissões antes de importar.

Para manter a procedência, use o ID da sessão como nome estável do documento
no Recall (por exemplo, `ses_abc.md`). Duas exportações da mesma conversa
são revisões da mesma fonte. O documento registra quem disse o quê: uma
proposta do assistente não equivale a uma decisão do projeto.

#### Ensaio com o Recall em 17/12/2026

Em uma conversa de 61 turnos, o extrator reduziu 10.036.541 bytes para
123.011 (98,77% de redução). Preservou os 61 pedidos e 59 respostas finais;
marcou duas respostas ambíguas para revisão. O Recall dividiu o documento
em 115 trechos. Esses números descrevem uma amostra e medem volume, não a
completude do conhecimento recuperado.

Três casos ajudam a avaliar a próxima versão:

- **Recuperação:** a busca global por `export-html` não trouxe a sessão nos
  20 primeiros resultados. Na coleção da sessão, a comparação entre Ciel e
  OMP apareceu em primeiro lugar.
- **Perda na extração:** o turno 44 anunciava os consumidores de `ciel-mode.ts`,
  mas a lista de quatro arquivos estava em um bloco `text` descartado. Refinar
  a consulta não recupera o que ficou fora do documento.
- **Atualidade:** o checkout já tinha um quinto consumidor, `footer.ts`.
  Para responder sobre o estado atual, confira o mapa e os imports do código.

O próximo experimento será no Trad: preservar evidências técnicas como listas
de arquivos sem reintroduzir saídas brutas de ferramentas. O comando no Ciel
serve de referência para comparar os resultados.

### Mapa do projeto

`ciel_map` consulta o índice interno do Ciel. Ele se atualiza sob demanda e
não gera os relatórios do Project Map em `project-map/out/`. O `map.sqlite`
do perfil guarda também as dez últimas varreduras com mudança de conteúdo,
cada uma com as contagens e até 200 caminhos. Reindexar o estado atual não
restaura esse histórico de `history` e `diff`. O SQLite usa `auto_vacuum`
incremental: depois de cada consulta, se mais de um quarto das páginas estiver
livre, o arquivo devolve esse espaço. Um índice antigo é convertido uma vez ao abrir.

O [comando](../go/cmd/ciel/main.go) [local `ciel map`](../go/cmd/ciel/map.go) e o agente usam as [mesmas consultas](../go/internal/mapreport/). Na raiz Git, `ciel map changes` compara o conteúdo de arquivos regulares em duas etapas: HEAD → índice e índice → disco. A comparação lê os bytes, inclusive de assets, sem aplicar filtros Git nem comparar permissões. `ciel map migration --path go` mostra só pares removido/adicionado com conteúdo idêntico e correspondência única. Se o arquivo também mudou, revise as duas entradas em `changes`. Use `--offset` com o `nextOffset` recebido.

`validate`, `boundaries` e `broken-links` verificam a estrutura do Ciel na raiz Git, nos caminhos visíveis ao mapa. Para conferir o commit, use o [Guardião](testes.md#guardião-de-documentação). Os [diagnósticos do grafo](../go/internal/projectmap/diagnostics.go) incluem grupos de imports cíclicos, imports não resolvidos, fontes idênticas analisadas, fontes com pelo menos 800 linhas e fontes sem documento no mapa. Não removem código.

O [cliente da sessão](../packages/coding-agent/src/core/tools/ciel-map.ts) enfileira
consultas e inicia um processo persistente na primeira chamada. O Rust lista
arquivos e monitora mudanças. O [índice Go](../go/internal/projectmap/) guarda
os dados sintáticos por arquivo, não uma cópia do código. Imagens, binários,
lockfiles e dados grandes aparecem na listagem sem ser lidos. Até quatro
analisadores trabalham em paralelo; só o dono da transação escreve no SQLite.
Os [links dos documentos](../go/internal/projectmap/docs.go) também entram no índice,
separados dos imports: `docs` mostra o que revisar quando um arquivo muda.

Por exemplo, mover `lib.ts` pode quebrar um import em `main.ts` sem que
`main.ts` mude. O Ciel reutiliza a análise sintática e resolve os vínculos
de novo sobre o inventário atual. No Linux, com monitoramento ativo, compara
identidade, tamanho, mtime e ctime antes de reutilizar dados. Sem monitoramento
confiável, volta a conferir o conteúdo. A sessão recebe só a página solicitada.

Para um caminho conhecido, prefira `read` ou `grep`. Na
[comparação local](testes.md#investigação-em-implementação), `trace` economizou
uma chamada ao seguir imports, mas não reduziu o tempo total. Antes, o mapa
listava `rust/crates/env/src/text.rs` sem ligá-lo a `main.rs`. Agora o
parser Rust reconhece `mod text;`, módulos declarados dentro de `mod a { … }`,
caminhos `crate::` e `super::`, grupos `use crate::{a, b}` e as raízes de
`src/bin`, `examples`, `tests` e `benches`. Caminhos para outros crates e
`#[path]` continuam fora do grafo. O terminal numera os passos de `trace`.

### Visualização do Bash

`npm run build:native` compila o [analisador Rust](../rust/crates/bash-view/src/main.rs).
A política Go avalia o script original com `shellCommandPrefix` antes da
execução. A aprovação mostra esse mesmo texto com caracteres de controle
escapados. O diálogo identifica o tipo de risco e o motivo de cada regra acionada,
o alvo, a ferramenta e o diretório. Para Bash sem caminho explícito, o alvo é o
comando completo, não uma lista inferida de arquivos. PageUp/PageDown percorrem
os detalhes longos sem mudar a escolha. As setas mudam a opção, Enter confirma e
Esc cancela. A seleção inicial é sempre **Negar**; **Permitir uma vez** vale apenas
para aquela chamada.

O analisador só separa etapas e condições para exibição: cada etapa
aparece como foi escrita. Cada linha cabe na largura do terminal, com o código
de saída da última etapa e a duração na borda direita.

Por exemplo, `echo 'ok' | grep outro | tail -1` pode terminar com código 0.
O terminal mostra que `grep` retornou 1 e que as outras duas etapas retornaram
0. Como elas rodam em paralelo, há uma duração para o pipeline. Comandos em
sequência recebem durações próprias. `&&` e `||` identificam comandos pulados.
Laços e blocos `if` são medidos como uma unidade.

O [adaptador da sessão](../packages/coding-agent/src/core/execution/bash-view.ts) envia
o script uma única vez ao executor Node ou Rust. Para várias etapas no Bash
padrão com `EPOCHREALTIME` (Bash 5+), um `BASH_ENV` temporário instala
`DEBUG` e `EXIT`. O registro privado contém horários, linhas e códigos de
saída, sem argumentos expandidos. A sessão salva a visualização em `details.rows`;
**Ctrl+O** revela o original mesmo depois de retomar a conversa.

Se já houver `BASH_ENV`, shell personalizado, sintaxe não suportada, processo
em segundo plano ou medição ambígua, o terminal usa o texto e o resultado
geral do Bash. A ausência do analisador também usa essa apresentação.

### Executor nativo

O [adaptador da sessão](../packages/coding-agent/src/core/execution/executor.ts) inicia
`bin/ciel-executor` sob demanda. O [cliente Go](../go/internal/executor/client.go)
negocia o protocolo do [daemon Rust](../packages/env/README.md) e correlaciona
pedidos simultâneos por ID. Se a
conexão cair após uma escrita, o cliente informa resultado desconhecido.
Só uma operação nova inicia outro daemon.

`CIEL_EXECUTOR` seleciona os adaptadores de arquivo e processo. A sessão
mantém formatação, diffs, filas por arquivo e truncamento comuns aos dois
caminhos. Para texto, `readText` conta linhas e bytes no daemon e envia só os
primeiros 50 KiB mais dois bytes para decidir o truncamento. A ponte foi mais
rápida na [comparação de 8 MiB](../scripts/ciel-read-contract.mjs) em Linux.
Node é o padrão. O ganho e a equivalência são avaliados por ferramenta no
Linux, independentemente da validação do PowerShell no Windows. Consulte os
[contratos](../contracts/README.md) e as [medições](testes.md).

Trad, Project Map e Ciel Export servem de referência para testes, filas,
indexação e privacidade. Assim como `ciel-pi` e `ciel-omp`, são projetos
externos e não participam do build ou da execução.

## Sincronizar com o Pi

`origin` aponta para `altvoratech/ciel`. A `main` local acompanha `origin/main`,
então `git pull` nela busca mudanças do Ciel. O Pi é a fonte de consulta
`upstream`. Em um clone novo, configure uma vez
`git remote add upstream https://github.com/earendil-works/pi.git`.

Para consultar o que mudou no Pi sem alterar a `main` nem os arquivos locais:

```sh
git fetch upstream main
git log --oneline main..upstream/main
git diff --stat main...upstream/main
```

Selecione correções relevantes para a CLI. Parta da `main` do Ciel atualizada,
com o trabalho local salvo e a árvore limpa:

```sh
git switch -c sync/pi main
git show --stat <commit>
git cherry-pick -x <commit>   # somente quando todo o commit se aplica
```

Para commits mistos, adapte apenas os trechos necessários e registre a origem.
Evite o merge integral: confira se o diff e o grafo de dependências não reintroduzem
`apps/`, Chord, Durable, Evals, Env remoto ou distribuição. Revise `piConfig`,
`bin`, perfis, OAuth, atualizações e ordem dos eventos. Confira os dois lockfiles
após mudanças no manifesto. Execute `npm ci --ignore-scripts`, `npm run build`, `npm run verify:cli`,
`node scripts/ciel-smoke.mjs` e os testes das áreas afetadas. O
[Guardião de Documentação](testes.md#guardião-de-documentação) também vale para esses
commits, mas o `cherry-pick` não roda os hooks e a falha só aparece no push. Confira
antes com `npm run docs-guard range origin/main..HEAD`. Para registrar
`Docs-Impact: none - sincronização com o Pi` na mensagem, use `git cherry-pick -x -e`.
Integre o
resultado revisado em `origin/main` mantendo o histórico do Pi. Recompile o
checkout usado pela CLI após atualizar a `main` do Ciel.

Os guias herdados em `packages/coding-agent/docs/` seguem o Pi para facilitar a
sincronização. Trechos sobre instalação, Nix e atualização, como em `quickstart.md`
e `cli.md`, descrevem a distribuição do Pi. Para o Ciel, use o [README](../README.md).
