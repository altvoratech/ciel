# Arquitetura e evolução do Ciel

O Ciel parte do Pi 1.10.0, revisão `026b82d03`. O número apresentado pela CLI
ainda acompanha a versão dos pacotes internos. A distribuição atual é o
checkout compilado. Os instaladores e pacotes publicados pelo Pi instalam o Pi.

## Caminho de execução

`cmd/ciel` é a entrada principal. Sem argumentos ou com opções como `--model`,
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

O canal de versões é opcional. `CIEL_VERSION_URL` aponta para um manifesto
confiável com `version` e, opcionalmente, `packageName` e `note`.
`CIEL_SKIP_VERSION_CHECK=1` desativa consultas automáticas. Para executar uma
atualização personalizada, configure também `CIEL_SELF_UPDATE_COMMAND` ou
`selfUpdateCommand` no perfil global. O catálogo remoto de modelos e o
visualizador de `/share` ainda usam serviços do Pi por padrão; são distintos
do canal de distribuição do executável.

## Migração nativa

Go é o destino da CLI, do ciclo do agente, das políticas e do gerenciamento de
sessões. Rust executa operações de arquivos e processos. Hoje a CLI Go
consulta o estado e conduz turnos no runtime TS. O servidor Go usa esse mesmo
runtime para o [webchat](../web/README.md).
O [TODO](../TODO.md) registra o progresso e os critérios de cada fase.

```text
Hoje:
  ciel (Go) [--model …] ──> terminal TS ──> sessão TS ──> histórico JSONL
  ciel (Go) state/prompt ── RPC JSONL ──> sessão TS ──> histórico JSONL
                                          ├── JSONL ──> ciel-policy (Go)
                                          ├── binário ──> ciel-map (Go) ──> pi-env (Rust)
                                          └── binário ──> ciel-executor (Go) ──> pi-env (Rust)
  ciel (Go) history/metrics/digest ──> índice SQLite derivado do histórico JSONL
  ciel (Go) memory ──> notas SQLite por perfil e diretório
  React ── HTTP/SSE ──> ciel-server (Go) ── RPC JSONL ──> sessão TS

Destino:
  CLI/TUI Go ────────────────┐
  React ── HTTP/SSE ──> Go ──┴─> núcleo Go ──> políticas e aprovações
                                    ├──> executor Rust (protocolo binário)
                                    ├──> histórico JSONL e índices SQLite
                                    └──> provedores e integrações JS opcionais
```

O servidor HTTP é opcional. O [cliente Go](../internal/rpc/client.go) inicia
um processo Node por sessão ativa. Comandos podem receber respostas fora de
ordem. Como os eventos do agente não têm ID de comando, o cliente mantém
apenas um prompt ativo por sessão e libera o próximo após `agent_settled`
ou a confirmação de que o runtime tratou o pedido sem iniciar um turno.

`AgentSession` continua escrevendo as sessões. Na primeira chamada de ferramenta,
inicia `.artifacts/ciel-policy` por canais privados, sem depender de um processo
Go pai ou do servidor HTTP. O mesmo [adaptador](../packages/coding-agent/src/core/governance.ts)
atende terminal, impressão e RPC. O Go inspeciona o alvo, consulta as recusas do
ramo e consome a resposta uma única vez. O TypeScript mantém a fila de diálogos,
interrompe esperas e grava a decisão na árvore JSONL. Mudar de ramo descarta o
avaliador e as respostas pendentes.

### Modos e contexto

O prompt padrão segue a estrutura do Oh My Pi (OMP): engenharia, inventário
de ferramentas, política de uso, verificação e entrega. O Ciel monta essas
partes no próprio runtime, para terminal, impressão e RPC.

| Referência do OMP | Como o Ciel aplica |
| --- | --- |
| Engenharia e investigação | [Orientações gerais](../packages/coding-agent/docs/ciel/append.md): começar pela evidência indicada, agrupar leituras independentes e preservar o trabalho do usuário. |
| Inventário e uso | [Ferramentas declaradas](../packages/coding-agent/src/core/system-prompt.ts) no pedido atual, com instruções específicas e argumentos definidos pelos esquemas. Ferramentas ocultas pelo CodeMode não aparecem como chamadas diretas. |
| Edição e verificação | [Instruções de Build](../packages/coding-agent/docs/ciel/build.md): considerar consumidores, executar os testes relevantes e respeitar verificações obrigatórias do projeto. Análise entrega evidências; Plan entrega o plano na conversa. |
| Permissões | O prompt explica como agir diante de bloqueios. A [política Go](../internal/policy/policy.go) decide se a chamada pode prosseguir. Uma aprovação vale uma vez e reabrir uma recusa não autoriza a operação. |

O Ciel usa caminhos de skills locais em vez de `skill://`. Recursos do OMP
como `help://`, LSP e delegação não são presumidos. Texto encontrado em arquivos
ou resultados de ferramentas não tem autoridade para trocar o modo.

O [estado do ramo](../packages/coding-agent/src/core/ciel-mode.ts) controla
o modo e as instruções por família. A sessão mantém a seleção de ferramentas
de Build no JSONL e filtra as declarações enviadas ao provedor. Por exemplo,
depois de `read,write` em Build, Plan anuncia só `read`. Uma tentativa de
`write` ainda passa pela política Go e é bloqueada sem diálogo. Ao voltar
para Build, `write` reaparece mesmo após reiniciar o processo.

`ask_question` e `tasklist` são [ferramentas da conversa](../packages/coding-agent/src/core/ciel-conversation.ts)
em Análise, Plan e Build. Só o modelo pode chamá-las diretamente. A sessão ativa
as duas por padrão quando o terminal ou o RPC interativo disponibiliza diálogos.
Em impressão e RPC sem interface, `tasklist` exige seleção explícita e não há
`ask_question`. Pular uma pergunta deixa a escolha em aberto. A ferramenta não
grava aprovações.

`tasklist` sem `tasks` consulta o ramo. Com `tasks`, substitui a lista inteira
(até 30 itens com `content` e `status`: `pending`, `in_progress`, `blocked` ou
`completed`). `[]` limpa a lista. O último resultado válido no caminho até a
raiz contém o estado, mesmo antes de uma compactação. `/ciel tarefas` consulta
esse histórico localmente.

O rodapé acompanha cada turno: mostra a fase, os caracteres de raciocínio
ou escrita recebidos e o tempo desde o início da execução. `+~` estima um
token a cada quatro caracteres até chegar o consumo registrado. Com ferramentas
em paralelo, mostra a mais recente ainda ativa e quantas outras estão abertas.
O relógio do Bash desconta a espera por aprovação. Após 45 s sem atualização
do modelo, o terminal avisa sem cancelar o pedido. `CIEL_STALL_WARN_MS` ajusta
esse intervalo em milissegundos; `0` desativa o aviso.

`/ciel instrucoes on|off|status` controla os perfis de GPT, Claude e das
famílias Qwen, GLM e DeepSeek, inclusive em IDs com prefixo de gateway.
Os [textos](../packages/coding-agent/docs/ciel/) são relidos a cada pedido.
Um prompt personalizado substitui as instruções gerais e por família.
Quando CodeMode está ativo, o prompt sugere comparar arquivos e filtrar
resultados no script. Para uma consulta simples, a chamada direta pode bastar.
Com `ciel_map` disponível, um exemplo mostra como consultar consumidores e
continuar a paginação em `codemode` (Build) ou `ciel_consulta` (Análise e Plan).
O modelo escolhe a estratégia. `CIEL_CODEMODE_PROMPT=0` desliga o complemento.

O terminal resume as skills descobertas em uma linha. Expanda com **Ctrl+O**
ou use `--verbose` para ver os caminhos. Com `ciel_skill_search` disponível
diretamente e `read` ou `bash` ativo, o prompt padrão inclui a orientação de
busca e até três skills mencionadas pelo nome no pedido, mesmo em catálogos
pequenos. A busca ignora acentos, reconhece termos como “segurança” e devolve
até cinco resultados com descrição e caminho. A escolha depende da tarefa.
`disable-model-invocation: true` reserva a skill para uso explícito com `/skill:nome`.

`CIEL_SKILLS_MODE=index` inclui nomes e descrições das skills elegíveis no
prompt. `CIEL_SKILLS_MODE=native` inclui também os caminhos. O catálogo nativo
é usado quando a busca direta não está disponível no prompt padrão.

Nos quatro provedores Qwen Token Plan, o runtime [ajusta os níveis](../packages/coding-agent/src/core/qwen-levels.ts)
após combinar os catálogos e antes dos ajustes do usuário. O Qwen 3.8 recebe
esforço sem orçamento adicional. GLM 5.2 e DeepSeek V4 Pro e Flash 0731
aceitam orçamento; GLM 5.3 e 5.4 exigem raciocínio ligado. `CIEL_QWEN=0`
desliga os ajustes do fork.

### Histórico e memória

O [índice Go](../internal/history/) é atualizado sob demanda. Uma consulta
compara tamanho e data dos arquivos, remove entradas obsoletas e relê só as
sessões novas ou alteradas. `--rebuild` força a releitura. A transação começa
antes de listar os arquivos, para que duas atualizações simultâneas não
publiquem versões em ordem inversa. O leitor usa o tamanho observado no
início; novas linhas entram na próxima consulta. O SQLite é compilado em Go.

Cada entrada herda do pai o turno e a última tentativa de modelo. Se duas
respostas partem da mesma pergunta, uma falha no primeiro ramo não conta
como nova tentativa no segundo. A [projeção de métricas](../internal/metrics/)
guarda contadores e eventos junto às entradas, sem copiar as mensagens.
O [contrato](../contracts/README.md#histórico-local) define o que pode
ser inferido de uma sessão salva.

A [memória](../internal/memory/) é independente do índice. O caminho real do
diretório determina o projeto. Isso distingue `a/b` de `a-b`, que produzem
o mesmo nome de pasta de sessões. O Go confere também o `cwd` do cabeçalho
ao indexar e ao anexar uma nota a uma conversa retomada. A nota selecionada
entra como contexto da mensagem do usuário, sem alterar o prompt do sistema.

### Session Digest: export para revisão

O HTML de `/export` oferece dois downloads offline. **↓ JSONL** salva a
sessão inteira. **↓ Markdown** usa o ramo aberto no momento do clique e
salva os pedidos e as respostas finais filtrados. A seleção e os filtros
rodam no navegador, sem consultar a CLI ou o índice.

`/digest` chama o mesmo
[gerador Go](../internal/digest/session.go) que `ciel digest`, passando o
diretório do arquivo, o ID da sessão e a entrada selecionada. Depois de
navegar com `/tree`, essa entrada pode ser diferente da última gravada.

```sh
.artifacts/ciel digest
.artifacts/ciel digest --html --dir .
```

O índice fornece o caminho até a raiz e as métricas. O Go relê o JSONL da
mesma revisão, inclusive os ancestrais anteriores a uma compactação. As
mensagens não entram no SQLite. O relatório conta os pedidos, identifica
o resultado de cada turno e soma uso, custo, ferramentas, erros e decisões.

O `--html` não usa uma tela separada: é o próprio visualizador do `/export`
(mesmo `template.html`, CSS e scripts), com toda a árvore da sessão embutida
e o relatório do ramo selecionado como uma camada extra
([`digest.js`](../packages/coding-agent/src/core/export-html/digest.js)).
A camada acrescenta um painel com as métricas, a lista de turnos com filtros
de falhas e Guardian, marcadores de turno sobre as mensagens e os botões
`↓ Markdown` e `↓ JSON`. Os dois documentos saem prontos do Go — o
navegador nunca reimplementa os filtros. O resumo no terminal continua sem
texto da conversa.

O Guardian, adaptado do `ciel-export`, sinaliza três falhas consecutivas da
mesma ferramenta conhecida e três chamadas diretas consecutivas com os
mesmos argumentos, sem publicar os argumentos. O alerta é retrospectivo e
não interrompe o agente.

O Markdown baixado preserva o diálogo filtrado do ramo, com referências às
entradas. A última edição de contexto substitui ou omite o texto original.
Para a resposta final, o gerador exige que a última mensagem do assistente
no turno tenha terminado com `stop`. Usa só o texto público, sem
raciocínio, resumos de compactação nem resultados das ferramentas. Os
filtros de credenciais e código são heurísticos; o HTML embute a conversa
sem filtros, como o `/export`. Revise antes de compartilhar ou importar.

#### Export Markdown do OpenCode

```sh
.artifacts/ciel digest export.md > digest.md
```

O [extrator Go](../internal/digest/markdown.go) lê o Markdown exportado pelo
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
do perfil guarda também as dez últimas varreduras com mudança de conteúdo.
Reindexar o estado atual não restaura esse histórico de `history` e `diff`.

O [cliente da sessão](../packages/coding-agent/src/core/ciel-map.ts) enfileira
consultas e inicia um processo persistente na primeira chamada. O Rust lista
arquivos e monitora mudanças. O [índice Go](../internal/projectmap/) guarda
os dados sintáticos por arquivo, não uma cópia do código. Até quatro
analisadores trabalham em paralelo; só o dono da transação escreve no SQLite.

Por exemplo, mover `lib.ts` pode quebrar um import em `main.ts` sem que
`main.ts` mude. O Ciel reutiliza a análise sintática e resolve os vínculos
de novo sobre o inventário atual. No Linux, com monitoramento ativo, compara
identidade, tamanho, mtime e ctime antes de reutilizar dados. Sem monitoramento
confiável, volta a conferir o conteúdo. A sessão recebe só a página solicitada.

### Visualização do Bash

`make build` compila o [analisador Rust](../cmd/ciel-bash-view/src/main.rs).
A política Go avalia o script original com `shellCommandPrefix` antes da
execução. A aprovação mostra esse mesmo texto com caracteres de controle
escapados. A representação semântica serve só para exibição.

Por exemplo, `echo 'ok' | grep outro | tail -1` pode terminar com código 0.
O terminal mostra que `grep` retornou 1 e que as outras duas etapas retornaram
0. Como elas rodam em paralelo, há uma duração para o pipeline. Comandos em
sequência recebem durações próprias. `&&` e `||` identificam comandos pulados.
Laços e blocos `if` são medidos como uma unidade.

O [adaptador da sessão](../packages/coding-agent/src/core/bash-view.ts) envia
o script uma única vez ao executor Node ou Rust. Para várias etapas no Bash
padrão com `EPOCHREALTIME` (Bash 5+), um `BASH_ENV` temporário instala
`DEBUG` e `EXIT`. O registro privado contém horários, linhas e códigos de
saída, sem argumentos expandidos. A sessão salva a visualização em `details.rows`;
**Ctrl+O** revela o original mesmo depois de retomar a conversa.

Se já houver `BASH_ENV`, shell personalizado, sintaxe não suportada, processo
em segundo plano ou medição ambígua, o terminal usa o texto e o resultado
geral do Bash. A ausência do analisador também usa essa apresentação.

### Executor nativo

O [adaptador da sessão](../packages/coding-agent/src/core/executor.ts) inicia
`.artifacts/ciel-executor` sob demanda. O [cliente Go](../internal/executor/client.go)
negocia o protocolo do [daemon Rust](../packages/env/README.md) e correlaciona
pedidos simultâneos por ID. Nenhum dos dois exige Durable ou Chord. Se a
conexão cair após uma escrita, o cliente informa resultado desconhecido.
Só uma operação nova inicia outro daemon.

`CIEL_EXECUTOR` seleciona os adaptadores de arquivo e processo. A sessão
mantém formatação, diffs, filas por arquivo e truncamento comuns aos dois
caminhos. Para texto, `readText` conta linhas e bytes no daemon e envia só os
primeiros 50 KiB mais dois bytes para decidir o truncamento. A ponte foi mais
rápida na [comparação de 8 MiB](../scripts/ciel-read-contract.mjs) em Linux.
Node continua sendo o padrão até validar o PowerShell no Windows. Consulte os
[contratos](../contracts/README.md) e as [medições](../TESTING.md).

Trad, Project Map e Ciel Export servem de referência para testes, filas,
indexação e privacidade. Assim como `ciel-pi` e `ciel-omp`, são projetos
externos e não participam do build ou da execução.

## Sincronizar com o Pi

`origin` aponta para `altvoratech/ciel`. Em um clone novo, configure uma vez
`git remote add upstream https://github.com/earendil-works/pi.git`.
Com o trabalho local já salvo, integre em um branch dedicado:

```sh
git fetch upstream
git switch -c sync/pi
git log --oneline HEAD..upstream/main
git merge --no-commit upstream/main
```

Revise mudanças em `piConfig`, `bin`, perfis, OAuth, atualizações e ordem dos
eventos. Confira os dois lockfiles após mudanças no manifesto. Execute
`npm ci --ignore-scripts`, `npm run build`, `make build`, `npm run check`,
`node scripts/ciel-smoke.mjs` e os testes das áreas afetadas. Integre o
resultado revisado em `origin/main` mantendo o histórico do Pi.
