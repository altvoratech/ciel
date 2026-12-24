# Contratos do Ciel

## Estado da sessão

`ciel state` inicia o [RPC JSONL](../packages/coding-agent/docs/rpc.md) do
checkout com `--no-extensions --no-session`. `state --continue` substitui
`--no-session` por `--continue`. A CLI envia `{"id":"1","type":"get_state"}`
seguido de LF e fecha a entrada após a resposta. O cliente Go também pode
consultar a sessão durante um turno.

O cliente aceita LF e CRLF, ignora eventos e respostas de outros IDs e exige
`command: "get_state"`, `success: true` e `data.sessionId` não vazio. A saída é
um objeto JSON com `sessionId`, `messageCount`, `cielMode` e, quando disponíveis,
`pendingCielMode`, `sessionFile` e `model.{provider,id}`. Erros vão para stderr com saída não zero.
Veja o [fluxo de teste](../testdata/rpc/state.jsonl).

## Histórico local

`history`, `metrics`, `digest` e `memory` rodam diretamente em Go. O perfil vem de
`CIEL_CODING_AGENT_DIR` ou `~/.ciel/agent`. A origem das conversas segue,
em ordem, `--session-dir`, `CIEL_CODING_AGENT_SESSION_DIR`, `sessionDir`
do perfil e a pasta padrão do diretório atual. Para uma pasta configurada
apenas em `.ciel/settings.json`, passe `--session-dir` explicitamente.

- `history [--rebuild]` lista sessões por última modificação, com `sessionId`,
  `timestamp`, `leafId`, `entries` e `partial`. `history <sessão>` retorna a
  árvore com `nodes` em ordem de gravação. `seq` começa em 1. `leafId` aponta
  para a última entrada gravada. `--branch <entrada>` restringe a consulta
  à entrada e aos ancestrais, inclusive antes de compactações. IDs são exatos.
- O índice aceita JSONL v2/v3, arquivos regulares e linhas de até 64 MiB.
  Preserva `id`, `parentId`, `firstKeptEntryId`, `tokensBefore`, `fromId` e
  `targetId`. Uma última linha válida sem LF entra normalmente. Uma última
  linha truncada sem LF fica de fora e marca `partial` após o cabeçalho.
  Linhas inválidas completas, IDs duplicados, pais ausentes ou falha de disco
  cancelam a atualização. Corrija a origem ou libere espaço e repita a consulta.
  Para recriar um banco ilegível, com as consultas fechadas, mova apenas o
  `history-*.sqlite` afetado e seus arquivos auxiliares e rode `history --rebuild`.
- `metrics [--branch <entrada>] [sessão]` usa a sessão mais recente se o ID
  for omitido. Conta cada entrada uma vez no recorte escolhido. `turn` e
  `request` referem-se aos números `seq` da mensagem de usuário e resposta do
  modelo no ramo. `retryOf` liga uma resposta à tentativa anterior com erro
  no mesmo turno. Não identifica tentativas internas do provedor. `tools`
  conta resultados e chamadas filhas registradas; `decisions` conta os
  registros do avaliador, inclusive recusas e reaberturas. `call` e
  `parentCall` correlacionam os eventos. `modelMs` soma durações informadas.
  `usage` agrega respostas, ferramentas, resumos, compactações e entradas
  `usage`, sem somar novamente tokens de raciocínio ou uso das chamadas filhas.
  `ciel_map`, `ciel_delegate`, `subagent`, `ask_question` e `tasklist` são identificados pelo nome, sem
  argumentos ou respostas. Para reclassificar entradas antigas marcadas como
  `other`, use `history --rebuild`.
- `metrics.tasks` resume a linhagem da entrada selecionada (por padrão, da
  última gravada). Os totais gerais e `events` continuam cobrindo a árvore
  inteira sem `--branch`. Eventos individuais `task.*` carregam o ID numérico em
  `task`, sem conteúdo ou motivo. `task.cleared` delimita uma nova lista depois
  dos cancelamentos. Em `metrics.tasks`, `list` começa em 1 e avança nessa
  fronteira: duas tarefas com o mesmo `id` em listas diferentes têm totais separados.
  Só snapshots com revisão e IDs entram na projeção.
  A primeira atualização do índice antigo reprocessa os JSONL na transação.
  `elapsedMs` soma os intervalos em aberto, incluindo espera e excluindo o
  período entre conclusão e reabertura. `activeMs` e `blockedMs` medem os
  intervalos em andamento e bloqueado entre entradas até a folha, não
  tempo de CPU. `attempts` conta entradas em andamento, `turns` conta pedidos
  distintos com atividade. Uma chamada é atribuída a cada tarefa em andamento
  no momento do registro; os totais por tarefa não são aditivos. `models` usa
  o mesmo identificador opaco do evento do modelo. `requests`, `retries`,
  `modelMs`, `tools`, `toolMs` e `failures` excluem a ferramenta de gestão
  `tasklist` dos usos de ferramentas; falhas incluem erros e filhos inacabados.
  A duração dos filhos já está na operação direta e não é somada novamente.
  A soma das durações das chamadas pode incluir sobreposição de trabalho.
- `digest [--branch <entrada>] [sessão]` seleciona apenas o caminho até a
  entrada indicada ou a última gravada. Sem ID, escolhe a sessão mais recente.
  O texto padrão resume a atividade, sem a conversa. `--html` gera o
  visualizador do `/export` com a sessão inteira e o relatório do ramo
  (`digest.requests`, `steps` = `metrics.requests`, `calls` = `metrics.tools`,
  `activity[].entry` = `seq` inicial do turno). O HTML oferece **↓ Markdown**
  (diálogo filtrado do ramo) e **↓ JSON** (o relatório), ambos preparados
  pelo Go. Sem `--dir`, a saída vai para stdout; com `--dir`, o Go cria um
  arquivo de nome único e imprime o caminho. `--json`, `--markdown` e
  `--excerpts` não existem.
- `/digest` não recebe argumentos: gera o HTML da entrada ativa de uma sessão
  salva em `projects/<sha256 do cwd>/exports/`, no perfil (diretório `0700`). Emite `ciel_status`
  com o caminho e retorna `handled`. O RPC web não disponibiliza o comando.
  A forma `ciel digest export.md` ou `ciel digest -` lê Markdown do OpenCode
  sem acessar o perfil.
- `memory set <chave>` substitui uma nota com texto UTF-8 da entrada padrão
  (até 16 KiB). Chaves de 1 a 64 caracteres ASCII começam com letra ou número
  e aceitam também `.`, `_` e `-`. `list` retorna um array de chaves ordenadas,
  `get <chave>` uma string JSON e `delete <chave>` é idempotente. Não há
  extração automática. `prompt --memory <chave>` exige a nota antes de enviar
  o primeiro turno e rejeita comandos locais como primeira mensagem.

### Leitores Go do agente

O [manifesto](../go/cmd/ciel-readers/main.go) de `ciel-readers --manifest` descreve
ferramentas, não comandos do canal RPC. Com `CIEL_GO_READERS=1`, sessões
persistentes com ferramentas nativas registram os dois leitores e a seleção
padrão com `read` os ativa. Listas exatas e exclusões prevalecem. Sem o binário
ou com manifesto inválido, a CLI avisa em `stderr` e não registra nenhum leitor.
`ciel_history` admite `limit` inteiro de 1 a 50 (padrão 5)
e lista metadados do projeto. `ciel_metrics` recebe `sessionId`, não uma folha:
agrega a sessão inteira. Para restringir o recorte, use `metrics --branch`
na CLI. Veja o [ensaio](../scripts/ciel-readers.mjs).

## Turnos em uma sessão RPC

`ciel prompt` inicia um único processo com `--no-extensions` para todas as
mensagens da invocação. Cada comando recebe um ID único naquele processo.
O cliente confere ID e nome da resposta. Eventos não identificam o comando;
por isso um segundo prompt simultâneo na mesma sessão retorna `ErrBusy`.
Consultas de estado e `abort` podem ocorrer durante o turno.

- `handled` completa o pedido sem exigir um evento final. `started` e `queued`
  exigem o aceite e `agent_settled`, em qualquer ordem. `agent_end` pode
  anteceder uma nova tentativa ou compactação.
- Em texto, a CLI mostra os blocos de texto da última mensagem completa do
  assistente por turno. Com `--json`, escreve os [eventos do runtime](../packages/coding-agent/docs/json.md)
  em ordem, sem respostas de controle. Diagnósticos ficam em stderr.
- Recusa do prompt, erro final do provedor, resposta truncada ou perda de
  conexão encerram a sequência com erro. Não há reenvio automático pelo Go.
- Cancelamento envia `abort` e espera a confirmação e o fim do turno por até
  dois segundos. Sem confirmação, descarta-se a conexão para impedir que um
  evento atrasado finalize outro turno. Ao fechar, o cliente envia EOF e
  aguarda até dois segundos antes de encerrar à força um processo travado.

## Atividade no terminal

`read`, `write`, `edit`, `bash`, `powershell`, `ls`, `find`, `grep`, `ciel_map`,
`ciel_delegate`, `subagent`, `ask_question` e `tasklist`
aceitam `i`, texto opcional com a finalidade da chamada. O campo faz parte dos
argumentos salvos. A política avalia a operação e o alvo, sem usar `i` para
decidir. O terminal determina sucesso ou erro pelo resultado e usa `durationMs`
quando disponível. A expansão do mapa exibe a página recebida, sem nova consulta.

O rodapé **Pedido** segue `parentId` até a última mensagem do usuário.
Conta entradas `toolResult` e seus erros, sem contar novamente chamadas
aninhadas. Soma o custo das mensagens do assistente e dos resultados nesse
trecho. A duração é o intervalo entre o registro do pedido e o da última
resposta ou resultado, incluindo esperas. Os totais de `metrics` têm escopo
mais amplo, descrito em [Histórico local](#histórico-local).

`ask_question` e `tasklist` são sequenciais e exclusivas do modelo, sem
chamadas aninhadas. A seleção padrão com `read` inclui ambas no terminal
e no RPC interativo, exceto o RPC web. Listas explícitas e exclusões se
aplicam. Sem interface, só `tasklist` pode ser selecionada explicitamente.

- `ask_question` recebe uma pergunta — `question` com `options` opcionais ou
  `questions` com 2 a 5 itens `{id, question, options?, allowOther?}` — nunca as
  duas formas juntas. Cada `options` tem 2 a 8 objetos `{label, description?, recommended?}`
  distintos; sem opções, abre a entrada de texto livre. No máximo uma opção por
  pergunta pode usar `recommended: true`. Ela aparece primeiro na TUI, no RPC e
  na chamada gravada, com o marcador `(recomendado)` apenas na apresentação.
  `index` começa em 1 na ordem exibida. A ordem relativa das demais opções e
  o significado de `wasCustom` não mudam. O seletor acrescenta
  “Escrever outra resposta”, salvo `allowOther: false` com opções. Na TUI, uma
  pergunta com opções ou um questionário abrem o diálogo inline (uma aba por
  pergunta mais uma aba de revisão que só envia com todas respondidas e avisa
  “Sem resposta: …”); “Escrever outra resposta” abre o editor embutido. Sem
  diálogo inline (RPC e texto livre), cada pergunta vira um seletor e uma
  entrada em sequência, com a descrição anexada à opção. Uma pergunta única
  responde texto JSON `{"answered":true,"answer":"…","index":n,"wasCustom":false}`;
  fechar o diálogo ou enviar texto em branco retorna `{"answered":false}`. Com
  `questions`, o resultado é `{"answers":[{id, answer?, index?, wasCustom?}, …]}`.
  `details` repete esses campos. Abortar o turno cancela a espera. A resposta não
  decide uma aprovação.
- `tasklist` sem argumentos de alteração consulta o último `toolResult` válido
  no ramo, inclusive antes da compactação. Toda alteração usa a `revision`
  atual (inicialmente 0) e escolhe **uma** forma:
  - `action: "add"` com `content` e sem `id` acrescenta uma tarefa. O estado
    padrão é `pending`.
  - `action: "update"` com `id` altera só os campos enviados: `content`,
    `status`, `blockedBy`, `blockReason`. Ao sair de `blocked`, o motor retira
    os campos de bloqueio. As dependências precisam estar concluídas para retomar.
  - `action: "clear"` esvazia a lista e reinicia a numeração em 1, sem zerar a
    revisão nem apagar o histórico. Inclua em `cancel` os IDs de todas as tarefas abertas.
  - `tasks` sem `action` substitui a lista por até 30 objetos `{id?, content,
    status, blockedBy?, blockReason?}`. Remover trabalho aberto exige os IDs
    em `cancel`. Uma substituição vazia não reinicia a numeração.

  O limite de 30 tarefas e os estados `pending`, `in_progress`, `blocked` e
  `completed` valem em todas as formas. O resultado é texto JSON
  `{"revision":1,"tasks":[…]}`. `add` e `update` retornam apenas a tarefa
  afetada em `tasks`; consulta, substituição e limpeza retornam a lista inteira.
  `details` sempre contém a lista completa com horários, `revision` e `lastId`.
  `details.tasks[].attempts` conta entradas observadas em `in_progress` pelo
  motor Go, incluindo retomadas e reaberturas. Não é exigido em dados antigos.
  `/tasks` mostra as tarefas do ramo: na TUI, uma sobreposição rolável (setas e
  PageUp/PageDown, Enter abre detalhes, Esc volta ou fecha); em impressão e no
  RPC, emite `ciel_status` com o resumo e
  retorna `handled` sem chamada ao modelo.

## Delegação

`ciel_delegate` exige seleção explícita em Implementação (`--tools +ciel_delegate`).
Só o modelo pode chamá-la. Recebe `tasks` com 1 a 6 objetos. Um lote maior é
rejeitado inteiro. Até duas tarefas rodam simultaneamente. Cada tarefa aceita:

| Campo | Contrato |
| --- | --- |
| `prompt` | Obrigatório, 1 a 4.000 caracteres. Não interpreta comandos de sessão. |
| `cwd` | Diretório da sessão ou subdiretório, conferido após resolver links. |
| `model` | `provedor/id` atual ou do conjunto selecionado pelo pai (`--models`). Por padrão herda o atual. |
| `tools` | Subconjunto dos leitores nativos ativos `read`, `ls`, `find`, `grep`, `ciel_map`. Omitir usa todos os disponíveis; `[]` desativa todos. |
| `maxTurns` | 1 a 8 respostas do modelo, padrão 4. Até 16 chamadas de leitores por tarefa. |
| `maxOutputTokens` | 1 a 16.384, padrão 4.096. Envia o saldo a cada pedido e desconta a saída informada pelo provedor. |
| `timeoutSeconds` | 1 a 180 s, padrão 60, contados ao sair da fila. |

Na variante `subagent` (`--tools +subagent`), o pedido é `agent` + `task`,
`tasks` ou `chain`, com `cwd` opcional por tarefa. Os resultados e eventos de
métricas seguem o formato do lote, com `agent`, `model`, `tools` e `cost` por
especialista. Até oito tarefas paralelas usam quatro vagas; uma cadeia repassa
`{previous}` e cancela o restante após falha. Cada resposta é limitada a 50 KiB
ou 2.000 linhas. O filho atua em Implementação com ferramentas nativas diretas
ativas no pai, filtradas pelo perfil. As aprovações ocorrem no pai, com o `cwd`
do filho e o ID da chamada de delegação. As regras abaixo são de `ciel_delegate`.

O filho usa Análise, verifica o caminho real de leitura dentro de `cwd` e
consulta o mapa desse diretório. Não recebe a conversa do pai, shell, escrita
ou delegação recursiva. Abortar o pai interrompe os filhos e cancela a fila.
Uma falha individual preserva os outros resultados.

O texto do resultado é um array JSON na ordem de entrada, com `status`,
`turns`, `calls`, `tokens`, `durationMs` e `answer` (corte sinalizado após
6.000 unidades UTF-16); a variante `subagent` acrescenta `agent`, `model`,
`tools` e `cost`. Só esses campos chegam ao modelo. `details.tasks` contém
os contadores e o estado: `queued` e `running` durante o progresso; `ok`,
`error`, `budget`, `timeout` ou `cancelled` ao terminar. Para a exibição,
`details.tasks` também guarda `toolCalls` (as últimas cinco chamadas, com
resumo de 60 colunas), `usage` (`input`, `output`, `cacheRead`, `cacheWrite`,
`cost`) e `error` (a mensagem da falha, que o texto já traz em `answer`);
esses campos não entram no texto do resultado. O lote indica erro quando nenhum filho termina
com `ok` nem com `budget`: um filho que atinge o limite de orçamento devolve resposta parcial e não é erro. `metrics` registra eventos `subagent` com `parentCall`, número
`task` a partir de 1, estado, duração e tokens quando disponíveis. O consumo
agregado entra uma vez, por `toolResult.usage` do lote.

## Modos e instruções

A sessão registra orientações temporárias como `custom_message` com `display: false`:

- `ciel-guardian` orienta a próxima resposta.
- `ciel-tasks` atualiza ou encerra o resumo das tarefas abertas. A sessão retoma o último resumo do ramo projetado e, após compactação, pode publicá-lo novamente.
- `ciel-skill-suggestions` apresenta até três nomes e descrições curtas no [modo contextual](../docs/ciel.md#modos-e-contexto). A sessão omite sugestões idênticas às últimas no contexto do ramo. A mensagem não inclui caminhos nem carrega instruções das skills.

A conversão para o modelo usa o papel `user`, mas essas mensagens não são pedidos do usuário nem autorizações. Não recompõem o prefixo de sistema. O modo e as regras de aprovação continuam no sistema.

O [runtime RPC](../packages/coding-agent/src/modes/rpc/rpc-mode.ts) aceita
`ask`, `plan` ou `build` no campo `mode` de `request_ciel_mode`. A resposta e
`get_state` distinguem `cielMode` ativo de `pendingCielMode` opcional. O
[cliente Go](../go/internal/rpc/state.go) usa `RequestCielMode` durante um turno
sem ocupar o canal do prompt. O status
não substitui a resposta do assistente. `get_web_state` usa `mode` e
`pendingMode` com `analise` no lugar de `ask`.

`handled` confirma o tratamento local do comando, não a aplicação. O último
modo válido fica em memória até o pedido inteiro estabilizar ou a operação
local terminar. Repetir o ativo cancela a pendência. Esc aplica a escolha
após a interrupção. Encerrar ou trocar de ramo descarta o pedido não aplicado.

`/ask`, `/plan`, `/build`, `/mode` e `/instructions [on|off|status]`
emitem `{"type":"ciel_status","text":"…"}` antes da resposta `handled`.
O texto não entra no contexto do modelo. `/mode` e `/instructions` sem argumento apenas consultam; uma
alteração de instruções exige a sessão ociosa. A aplicação de uma alteração
cria uma entrada `custom` no ramo, mesmo
antes da primeira conversa. A última entrada de cada tipo no ramo determina
o estado:

- `ciel-modo`: `{"mode":"ask"}`, `{"mode":"plan"}` ou `{"mode":"build"}`.
  `ask` seleciona Análise, `plan` seleciona Planejamento
  e `build` seleciona Implementação, o padrão. Uma
  entrada de modo corrompida seleciona Análise. Em `ask` e `plan`, o campo
  opcional `listers` (por exemplo `{"mode":"plan","listers":["ls","find"]}`)
  guarda quais de `ls`, `find` e `grep` o modo ativou. Ao voltar à Implementação, só
  essas são desativadas; as que já estavam ativas continuam.
- `ciel-instrucoes-do-modelo`: `{"enabled":true}` ou `{"enabled":false}`.
  O padrão é ligado. O modelo selecionado determina o perfil.

Os comandos de troca não aceitam argumentos. Repetir o modo atual não grava
entrada. O [servidor web](../go/internal/server/web.go) converte `analise` em
`ask` e usa `request_ciel_mode` sem gerar texto de comando. O [contrato HTTP](../web/contract/routes.md)
de `/mode` não muda.

`/plans` lista os planos e `/plans open [nome]` abre o atual ou o indicado.
`/plans save` grava na biblioteca e `/plans export` grava no projeto.
`/plans status` mostra os passos sem chamar o modelo. `/plans execute` inicia
a execução do plano aprovado em Implementação. `/plans revise` é exclusivo
do terminal interativo.

`evaluate.call.mode` é obrigatório. Em `ask` e `plan`, o Go exige `builtin:true`,
sem indicação destrutiva, e aceita apenas `read`, `ls`, `find`, `grep`,
`ciel_map`, `ciel_skill_search`, `ciel_consulta`, `ask_question` e `tasklist`.
A sessão verifica a identidade da
implementação antes de afirmar a procedência. Ferramentas de extensões com
o mesmo nome são bloqueadas. Modo ausente ou desconhecido resulta em `deny`.
O comando `/changes` requer Implementação.

Com CodeMode ativo, a sessão oferece `ciel_consulta` em Análise e Planejamento.
O script usa o mesmo executor isolado, sem `models.*` nem persistência
de `store()`. Só pode chamar leitores nativos ativos; cada chamada aninhada
passa pela mesma política.

## Mapa do projeto

`npm run build:native` prepara `ciel-map` e `pi-env`. Com o daemon instalado,
a seleção padrão com `read` inclui `ciel_map` quando o diretório contém `.git`,
`go.mod`, `package.json`, `pyproject.toml` ou `Cargo.toml`. Use `--tools +ciel_map`
para incluir explicitamente ou `--tools -ciel_map` para excluir. A sessão fornece
o diretório e o perfil. Não é necessário ligar `CIEL_EXECUTOR`.

| `action` | Entrada e resultado |
| --- | --- |
| `overview` | Totais e, por workspace JS ou diretório de primeiro nível, `files`, `lines` e `assets`. |
| `files`, `symbols`, `orphans` | Filtros opcionais `path` e `query`. Órfãos são candidatos sem consumidores conhecidos. |
| `inspect`, `deps`, `impact` | `path` relativo ou workspace JS por pasta ou nome. `all:true` segue dependências ou consumidores indiretos. |
| `docs` | Documentos Markdown que cobrem o arquivo `path`, inclusive um já apagado. `via: "file"` indica link direto; `via: "directory"`, link para a pasta, para um arquivo vizinho ou para a pasta ligada mais próxima acima. Citar um arquivo em um documento não o torna consumidor em `impact` nem o retira de `orphans`. `inspect` lista os links diretos em `documentedBy`. |
| `trace` | Caminho mínimo do arquivo `path` ao arquivo `to`, na direção dos imports. |
| `history`, `diff` | Até dez estados distintos recentes, com `added`, `modified` e `deleted`, e alterações entre os dois últimos. Cada varredura guarda até 200 caminhos; `diff` termina com `{"omitted": n}` quando há mais. Uma movimentação aparece como exclusão e inclusão. Não consulta commits. |
| `changes`, `migration` | Na raiz Git, compara HEAD → índice (`staged`) e índice → disco (`workspace`). Mostra caminhos e estados, nunca conteúdo. `migration` filtra movimentos exatos, sem tentar adivinhar renomeações ambíguas. |
| `validate`, `broken-links`, `boundaries` | Diagnósticos de raiz, links locais e localização de fontes Go/Rust segundo as convenções do Ciel. Não substituem a validação de commits. |
| `broken-imports`, `cycles`, `hotspots`, `duplicates`, `coverage` | Imports não resolvidos, grupos cíclicos, arquivos de código grandes, conteúdo idêntico em fontes analisadas e fontes sem documento associado no mapa. São indícios, não autorização de remoção. |

Resposta: `items`, `count` e, se houver outra página, `nextOffset` para usar
em `offset`. Só `overview` e `inspect` incluem `totals`. Imagens, fontes,
binários, arquivos compactados, lockfiles e dados JSON/JSONL/CSV acima de
256 KiB são listados com papel `asset`, sem leitura. Os catálogos MCP do
laboratório (`lab/catalog/*.json`) recebem esse papel em qualquer tamanho.
`totals` os conta em `assets` e `assetBytes`, fora de `files`, `bytes` e `lines`.
`limit` é 30 por padrão, até 100; cerca de 24 KB por página.
Cada consulta atualiza o inventário. `changes` e `migration` comparam bytes de arquivos regulares, inclusive assets, sem aplicar filtros Git ou comparar permissões. Os diagnósticos de disco e Git não criam visitas no histórico. Uma lista truncada falha antes de atualizar
`map.sqlite` no diretório de dados do projeto. Apagar esse índice com as sessões
fechadas descarta o histórico de varreduras e permite reconstruir o mapa atual.

Na primeira consulta a sessão inicia `ciel-map`, que mantém seu próprio
`pi-env`. A ponte usa os mesmos frames do executor. A sessão enfileira as
consultas; o Go limita cada uma a dois minutos e o inventário a 30 s,
150.000 entradas e 12 MiB. Cancelar envia o ID do pedido. Sem resposta em
dois segundos, a sessão fecha a conexão; uma nova consulta abre outra.

O daemon respeita exclusões Git e não segue links. O mapa exclui também o perfil,
`.env*`, `.ciel`, `.pi`, dependências e saídas de build comuns. Para a regra de raiz,
`validate` também verifica os nomes dos `.md` e `.html` ignorados pelo Git, mantendo
as exclusões do mapa. Não lê o conteúdo desses arquivos nem os adiciona ao índice.
Binários e arquivos
acima de 4 MiB entram apenas no inventário para análise de imports. Há análise de TS/JS, Python e Go,
com suporte parcial a Astro, MDX e Rust. Em Rust, o mapa extrai nomes com
visibilidade explícita, liga `mod x;` a `x.rs` ou `x/mod.rs` e considera o
primeiro módulo de `use crate::x::…` quando declarado em `lib.rs` ou `main.rs`.
Confirme grupos, macros, `#[path]` e configurações condicionais no código.
Reanalisar o cache antigo não conta como edição. Vínculos de build são
inferências; imports calculados podem faltar.

## Visualização do Bash

O runtime envia o script pela entrada padrão de `ciel-bash-view` e lê um
array JSON de pipelines. O auxiliar dura uma análise, com prazo de 1 s,
buffer de 512 KiB e até 128 pipelines de até 128 etapas. Falha ou ausência
do auxiliar mantém a exibição do comando original. A política e a execução
recebem o Bash original com o prefixo configurado. A visualização não
reexecuta etapas e fica salva em `details.rows` quando disponível.

## Governança e aprovações

`npm run build:native` cria `ciel-policy` junto à CLI. A sessão usa JSONL em stdin/stdout
privados, uma solicitação por vez, IDs numéricos crescentes e limite de 4 MiB
por solicitação. O avaliador recebe ferramenta, diretórios, caminho, comando
efetivo e indicação de operação destrutiva. Não recebe o conteúdo de `write`
ou as substituições de `edit`. A inspeção tem prazo de três segundos; a sessão
descarta a conexão se não obtiver resposta válida em cinco segundos. Não há
reenvio da operação afetada.

1. `evaluate` recebe os dados da operação e as entradas `ciel-aprovacao` do
   ramo ativo em ordem. `allow` libera a chamada. `deny` prevalece sobre todas
   as outras regras. `prior-refusal` mantém uma recusa explícita e `prior`
   mantém um bloqueio sem atribuí-lo ao usuário.
2. `ask` e `review` exigem uma escolha, com todos os motivos no mesmo diálogo.
   A sessão envia `answer` com `ticket` igual ao ID de `evaluate`. O Go consome
   o pedido antes de responder e repete a inspeção ao aprovar. Se os achados
   mudarem, a ação é cancelada. **Permitir uma vez** retorna `approved`.
   Cada achado traz `reason` em inglês e `reasonCode` para o texto em português.
   Em `deny`, o `reasonCode` `reescrever` indica que a chamada não pôde ser
   verificada como foi escrita; ele só vem primeiro se nada nela for proibido.
   A chave de recusa usa `rule`, independentemente desses textos.
3. **Negar** grava `ids`, `refused: true` e `explicit: true`. A chave de uma
   ação inclui diretório, regra e recursos, sem o ID transitório da chamada.
   `/reopen <id>` envia `reopen` e grava `refused: false` apenas se o
   ramo contiver a recusa. Isso permite nova revisão. Encerrar o seletor,
   expirar, abortar ou perder o avaliador não cria recusa.
4. Os registros `ciel-decisao` e `ciel-aprovacao` usam o escritor da sessão.
   A auditoria contém ferramenta, `toolCallId`, `parentToolCallId` quando
   houver, resultado, regras e motivos estáticos. Os detalhes de revisão
   não são copiados para a auditoria. Ações comuns liberadas não geram entrada.

5. Em sessão persistida, `branch` identifica projeto, perfil, sessão e arquivo,
   com `refs` do ramo ativo (ID de concessão e entrada pai). Para `write` ou
   `edit` nativo com apenas `fora-do-projeto`, o Go pode retornar `directory`.
   Só então aceita `answer: "grant"` no ticket, com `parent` da decisão.
   Reavalia e retorna `granted` com a concessão privada. A sessão grava
   `grantId` em `ciel-aprovacao`. Sem registro privado, a referência não libera.
6. `reused` autoriza depois da inspeção e da consulta de recusas e gera
   `ciel-decisao`. `/permissions` envia `permissions` para listar as concessões
   ativas do ramo. `/revoke <id>` e `/revoke all` enviam `revoke` com o ID ou
   `todas`, respectivamente. O serviço remove os registros privados e devolve
   as concessões retiradas. A sessão registra `revoked` por concessão.
   Os caminhos não são copiados para esses eventos.

Para `git commit --amend`, `git commit -a` e `git push`, inclusive
`--force-with-lease`, o avaliador exige aprovação individual. Duas dessas operações
na mesma chamada são bloqueadas. A revisão mostra o comando, a pasta, o ramo e
`HEAD`; para commit, conta entradas preparadas e reavalia seu estado ao aprovar.
Para push, a comparação com o upstream é local e não determina o destino de um
refspec explícito. Essa inspeção de comandos não é um hook global do Git: não
intercepta operações internas de programas arbitrários. Reinicie a CLI após
recompilar para substituir o avaliador de uma sessão já aberta.

O RPC envia `extension_ui_request` com `method: "approval"`, `toolName`,
`title` e `timeout: 120000` em milissegundos. A resposta é
`{"type":"extension_ui_response","id":"…","decision":"approve"}` ou
`decision: "refuse"`. O campo opcional `grant` permite também `decision: "grant"`
conforme o [contrato RPC](../packages/coding-agent/docs/rpc-extension-ui.md#approval).
Só a primeira resposta do diálogo vale. `cancelled: true`,
`value` e `confirmed` não autorizam a chamada. Perguntas usam `select` ou
`input` com `kind: "question"`. A seleção de confiança usa `kind: "project_trust"`,
com identificadores em `options` e textos em `labels`, na mesma ordem.
`abort_bash` interrompe
o Bash direto e `abort` interrompe o turno. O cliente `ciel prompt` define
`CIEL_RPC_HEADLESS=1`; assim como impressão e JSON, reutiliza concessões válidas,
mas bloqueia sem abrir diálogo se ainda for necessária uma decisão.

Diferenças em relação ao `ciel-pi`: proteção do perfil Ciel inteiro, parser
Bash em Go, revisão obrigatória de PowerShell e de mutações MCP reconhecidas,
incluindo ferramentas com `destructiveHint`. `secure_sudo` pede aprovação para
o programa resolvido e o vetor de argumentos após os hooks. A autenticação usa
o auxiliar local do sudo; o prazo padrão é 300 s, entre 1 e 1800 s.
Regras e limites na [política de segurança](../.github/SECURITY.md).

## Servidor local

`ciel-server` escuta em `127.0.0.1` e imprime a URL na primeira linha.
`GET /healthz` retorna HTTP 200 e `{"status":"ok"}`. Indica que o servidor
está atendendo; não inicia o runtime nem consulta provedores.
O [contrato web](../web/contract/routes.md) descreve conversas, modelos,
ferramentas, aprovações e os fluxos SSE do autor e do observador. O servidor
valida Host e origem e aceita corpos JSON de até 1 MiB. O RPC web expõe
`get_web_state` para consultar modo, modelos disponíveis e ferramentas.
`tools[].mayRequireApproval` sinaliza a possibilidade de revisão. A política
decide sobre cada chamada com os argumentos efetivos.
`ciel_tool_checked` marca a passagem pela política antes de `tool_start`.

## Executor privado

`CIEL_EXECUTOR=rust` seleciona as oito implementações nativas. Uma lista
separada por vírgulas seleciona ferramentas individuais e `node` mantém o
padrão; um nome desconhecido impede o início da sessão. A seleção não altera a lista de ferramentas ativas. `npm run build:native` compila Go e o daemon release
em `bin/pi-env`.

Uma conexão privada por sessão, com frames binários de até 16 MiB. O Go reserva
o ID 1 para `hello`, exige protocolo 1, versão não vazia e recurso `process`.
O prazo de abertura é 5 s. Pings a cada 5 s detectam 30 s de silêncio. Eventos
podem se intercalar, mas cada ID recebe um único resultado ou erro. Sem resposta
ao cancelamento em 2 s, a sessão descarta a conexão. Cada pedido, exceto
`process`, que tem prazo próprio, é cancelado após 150 s sem resposta. Se o
binário não inicia, o erro indica `npm run build:native` em vez de perda. A perda invalida todos os
identificadores de arquivo e cancela as chamadas pendentes. Uma escrita pode
ter sido aplicada parcial ou integralmente; não há repetição automática.

O [protocolo binário](../packages/env/docs/protocol.md) possui semântica própria
para `scanLines`: a contagem descarta o BOM inicial. Para reproduzir a CLI,
`readText` preserva o BOM, conta linhas e bytes UTF-8 na origem e devolve
até 50 KiB mais dois bytes para a decisão de truncamento. Imagens e intervalos
fora desse contrato usam `open`, `pread` e `close` na mesma conexão.
O caminho nativo aceita arquivos regulares. `write` e
`edit` escrevem blocos de até 256 KiB. `ls` usa os metadados de `readdir`
e resolve links separadamente.

`find` e `grep` conservam `fd` e `rg`. `process` transmite bytes de stdout e
stderr e encerra o grupo quando o líder sai, inclusive processos de fundo que
manteriam os canais abertos no Node. O Bash do modelo usa `timeout` explícito
ou `CIEL_BASH_TIMEOUT_SECONDS` (padrão 600). Após timeout confirmado, a saída
parcial acompanha o erro e o daemon aceita outro comando. O Bash direto da
sessão continua com cancelamento manual.

### Correspondência dos testes locais de Env

| Comportamento anterior | Exercitado por `npm run test:contract` |
| --- | --- |
| `conformance`: arquivos, links, identificadores, paginação, nomes inválidos, inventário, limites, watch nativo e polling, Bash | [local.test.ts](../packages/env/test/local.test.ts), leitura tripla e cliente Go |
| `differential`: sequências com semente | `local.test.ts`: 60 sequências de 25 passos, comparando bytes com Node após escrita, append, truncamento e renomeação |
| Processo, argumentos literais, streams, saída parcial, bytes e linhas omitidos por janela, timeout e cancelamento | [process.test.ts](../packages/env/test/process.test.ts), `local.test.ts` e [ponte Go](../go/internal/executor/client_test.go) |
| Cancelamento antes e depois de `hello`, fechamento, silêncio e perda da conexão | [remote-abort.test.ts](../packages/env/test/remote-abort.test.ts), [connection.test.ts](../packages/env/test/connection.test.ts) e testes Go com `-race` |

Os 86 testes anteriores incluíam comparações pela interface de Durable e pelo
adaptador remoto. Os 59 testes locais incluem conexão direta, `scanLines`,
substituição de arquivos e monitoramento após renomeação e remoção.
Não há equivalência caso a caso: saem os contratos de `RemoteExecutionEnv`,
contexto Chord, transporte SSH e a comparação com o ambiente de Durable.
A [leitura tripla](../scripts/ciel-read-contract.mjs) usa os bytes do daemon
sem passar pelo adaptador Go de produção. `npm run test:integration` verifica as
ferramentas da sessão, incluindo a reconexão depois de uma falha.

## Inventário Git

`/changes` retorna `handled` e uma mensagem `ciel-mudancas`. O conteúdo
em português aparece na saída do Go e do modo `-p`. A sessão usa `details.modelText`
em inglês no contexto do modelo, preservando caminhos e títulos dos commits. Não inicia
um turno. Compara somente um ancestral registrado como `ciel-git-checkpoint`
no mesmo diretório, referência Git e ramo da sessão. A coleta exige a raiz do
projeto e limita a soma das saídas a 128 KiB e o tempo a 8 s. Não inspeciona
submódulos, não executa hooks e omite `status` se detectar filtros externos.
