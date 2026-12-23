# Guia de uso do Ciel

Referência dos comandos e recursos da CLI. Para instalar, comece pelos
[primeiros passos](../README.md#primeiros-passos).

- [Comandos](#comandos)
- [Acompanhar o trabalho no terminal](#acompanhar-o-trabalho-no-terminal)
- [Modos da conversa](#modos-da-conversa)
- [Planos](#planos)
- [Mapa do projeto](#mapa-do-projeto)
- [Investigações em paralelo](#investigações-em-paralelo)
- [Ramos e cópias](#ramos-e-cópias)
  - [Resumo do trabalho atual](#resumo-do-trabalho-atual)
  - [Revisar a compactação](#revisar-a-compactação)
- [Uma conversa em vários comandos](#uma-conversa-em-vários-comandos)
- [Histórico e memória do projeto](#histórico-e-memória-do-projeto)
- [Digest da sessão](#digest-da-sessão)
- [Aprovações](#aprovações)
- [Executor nativo experimental](#executor-nativo-experimental)
- [Onde ficam os dados](#onde-ficam-os-dados)

## Comandos

| Quero… | Comando |
| --- | --- |
| Abrir o terminal interativo | `ciel` |
| Escolher uma conversa anterior | `ciel --resume` |
| Retomar a última conversa do projeto | `ciel --continue` |
| Consultar a sessão salva sem chamar o modelo | `ciel state --continue` |
| Listar sessões do projeto e seus IDs | `ciel history` |
| Ver a árvore de uma conversa | `ciel history <id-da-sessão>` |
| Consultar consumo e decisões da última conversa | `ciel metrics` |
| Consultar o trabalho atual sem compactar | `/summarize` no terminal |
| Reduzir o contexto antigo | `/compact` ou `/compact-review` para revisar antes |
| Consultar o relatório local da última conversa | `ciel digest` |
| Salvar o relatório do ramo aberto em HTML | `/digest` |
| Exportar a conversa completa | `/export` (HTML) ou `/export conversa.jsonl` |
| Baixar o diálogo filtrado do ramo atual | `/digest` → abra o HTML e clique em **↓ Markdown** |
| Listar as notas do projeto | `ciel memory list` |
| Incluir uma nota no próximo pedido | `ciel prompt --memory <chave> "mensagem"` |
| Fazer uma consulta sem salvar a conversa | `ciel prompt --no-session "Explique o package.json"` |
| Acompanhar eventos em JSONL | `ciel prompt --continue --json "Mostre os testes relevantes"` |
| Consultar o modo ativo e a troca pendente | `/mode` |
| Consultar as instruções do modelo | `/instructions` |
| Ligar ou desligar as instruções da família do modelo | `/instructions on` ou `/instructions off` |
| Listar permissões do ramo e reutilizações | `/permissions` |
| Revogar uma permissão ou todas as do ramo | `/revoke <id>` ou `/revoke all` |
| Reabrir uma recusa no ramo atual | `/reopen <id>` no terminal |
| Consultar as tarefas do ramo sem chamar o modelo | `/tasks` |
| Trocar de modo direto | `/ask`, `/plan` ou `/build` |
| Abrir o plano atual | `/plans open` |
| Ver os passos do plano em acompanhamento | `/plans status` |
| Salvar o plano manualmente com outro nome | `/plans save [nome]` |
| Exportar o plano para `plan/` do projeto | `/plans export` |
| Listar e abrir planos salvos | `/plans` |
| Revisar ou executar um plano | `/plans revise` ou `/plans execute` |
| Ver mudanças Git sem chamar o modelo | `/changes` na raiz do projeto, após `npm run build:native` |
| Ver TTFB, retries e travamentos do último run | `/trace`, ou `npm run trace` no checkout |

## Acompanhar o trabalho no terminal

Na inicialização, `[Skills] 78 · on demand` indica quantas skills foram
descobertas. **Ctrl+O** abre a lista. Por padrão, `ciel` e `ciel --continue`
mostram ao modelo o índice de nomes e descrições das skills elegíveis. Os
caminhos e as instruções são buscados sob demanda. Veja os [modos de descoberta](ciel.md#modos-e-contexto).
No menu `/`, as skills ficam agrupadas em `skill:` com a
quantidade disponível; selecione essa entrada e continue digitando para
percorrer o catálogo. Digitar o nome de uma skill também funciona, e
`/skill:nome` escolhe uma diretamente.

O tema embutido `ciel` usa a paleta de `docs/ciel.svg`, com a marca `>_ Ciel`,
sem fontes especiais. Escolha-o em `/settings` ou `/theme`. A borda superior
do editor mostra a marca, o nome do projeto e o modo. A barra de status fica
logo abaixo do editor, com caminho, branch, estado do pedido, custo, modelo e
uma régua proporcional de contexto.

Cada chamada nativa aparece numa caixa: o estado (`✓`, `◉ Running`, `× Error`),
a duração e a finalidade informada pelo modelo ficam na borda superior; o
comando ou alvo, com realce de sintaxe no Bash, fica acima de uma régua e o
resultado compacto abaixo dela. O fundo da caixa permanece depois da execução e
muda com o estado: cinza em andamento, verde no sucesso e vermelho no erro, nos
temas `dark` e `light`. Leituras ou buscas consecutivas se agrupam numa caixa
**Read (N)** ou **Search (N)**, preservando a expansão individual. `✓` indica
que a ferramenta terminou sem erro; uma busca com zero resultados também termina
com `✓`.

`read` indica quantas linhas retornou e avisa se há mais conteúdo. `ciel_map`
mostra os totais do projeto ou uma prévia dos resultados. Clique em uma chamada
ou use **Ctrl+O** para expandir os detalhes, inclusive após `ciel --continue`.

No Bash do modelo, cada etapa do script aparece como foi escrita, com o próprio
código de saída e o tempo do pipeline. **Ctrl+O** mostra o Bash original,
incluindo o prefixo configurado. O diálogo de aprovação sempre usa o comando
original. [Veja quais scripts têm medição por comando](ciel.md#visualização-do-bash).

A barra de status acompanha o turno, a resposta do modelo, as ferramentas em
execução e a espera por aprovação. `+~` indica uma estimativa de tokens durante
a resposta. Após 45 segundos sem atualização do modelo, o terminal avisa e
continua aguardando. Ajuste o intervalo com `CIEL_STALL_WARN_MS` ou use `0`
para desativar o aviso.

Cada execução também deixa um trace, no terminal, em `-p` e no RPC. Ao fim
do pedido, uma entrada oculta `ciel-run-trace` resume o run na sessão:
requisições, retries (do provedor e da sessão), tempo até a primeira resposta
(TTFB), maior intervalo do stream, travamentos, ferramentas, tamanho do
raciocínio e edições de código sem verificação posterior. O detalhe por
requisição fica em `<sessão>.trace.ndjson`, ao lado do arquivo da sessão.
Para depurar, rode no mesmo diretório, em dois terminais:

1. `npm run dev:trace` abre o Ciel a partir do código-fonte com captura e
   telemetria.
2. `npm run trace:live` mostra a sessão selecionada e acompanha os eventos.
   Pode iniciar primeiro: se não houver trace, aguarda a primeira execução.
   Havendo traces, abre o mais recentemente modificado. Enquanto o processo
   identificado no início da execução estiver vivo, mantém a sessão escolhida.

Se houver mais de uma sessão, use `npm run trace:live -- 01a29995`, com espaço
depois de `--` e pelo menos seis caracteres do ID de `/session`. Um prefixo
ambíguo exige mais caracteres. Um caminho explícito também fixa a sessão.
`npm run trace:live -- --full` remove o limite de 160 caracteres por item.
O leitor mostra instruções alteradas e mensagens novas, sem repetir todo o
histórico. Distingue a entrada original, substituições explícitas de
`systemPrompt` por extensão e o conteúdo enviado ao provedor. Exibe os blocos
que o provedor devolveu, não raciocínio interno indisponível na resposta.

`/trace` resume a última execução. `npm run trace` lê os eventos da sessão
mais recente, sem abrir o arquivo privado. Para filtrar, use
`npm run trace -- --run <id-da-execução> [sessão]`. `--json` emite as linhas
do trace sem formatação e não aceita `--content`.

- **Telemetria:** `CIEL_TRACE_TELEMETRY=1 npm run dev` ativa só a instrumentação
  das chamadas da conversa. O SDK usa o contexto em memória do Pi por chamada.
  Após o encerramento dos spans, o Ciel grava eventos, métricas e estado sem o
  texto livre do erro. O leitor usa `renderTrace()` do Pi para exibir duração,
  primeiro evento, blocos, tokens, cache e custo. As decisões de política,
  ferramentas e limites de compactação são eventos do Ciel.
- **Conteúdo privado:** `CIEL_TRACE_PAYLOAD=1` grava entrada, instruções,
  payload, resposta, argumentos e resultados em `<sessão>.payload.ndjson`.
  O arquivo é criado com modo `0600`. Pode conter segredos. Não o compartilhe.
  Cada linha privada é escrita antes do evento que a referencia por `contentId`
  e execução; retomar a sessão pode repetir o número da requisição.
- **Diagnóstico:** se aparecer “sem payload capturado”, confira a sessão e o
  estado da captura no início da execução. O provedor também pode não ter
  informado o payload. O leitor não ativa captura retroativa. Sem
  `--content`, nenhum conteúdo privado é lido. Com `--no-session`, não há
  gravação de trace nem de payload.

Teste local com perfil temporário, provedor HTTP de loopback e dois painéis:
`CIEL_TEST_DEV_TRACE=1 CIEL_TEST_TRACE_TMUX=1 node --test scripts/ciel-trace-live.test.mjs`.

**Pedido** conta as chamadas com resultado no ramo atual desde a última
mensagem do usuário. Mostra erros, duração ao terminar e custo estimado
quando disponível. Cada resposta final também recebe no transcript uma linha
com duração, tokens, chamadas, erros e custo do pedido, inclusive ao retomar a
sessão. Os totais de tokens e custo acumulam a sessão inteira.

Em trabalhos com várias etapas, `tasklist` mostra o progresso acima do editor.
Cada tarefa tem um número, como `#3`. A conversa resume a atualização; **Ctrl+O**
expande o resultado daquela chamada. O painel desaparece quando não há pendências.

Use `/tasks` para ver a lista atual do ramo, inclusive as concluídas. Navegue
com as setas ou **PageUp/PageDown**. **Enter** mostra o motivo de um bloqueio e
as tarefas das quais ele depende. **Esc** volta ou fecha. `/tree` e `--continue`
recuperam a lista do ramo escolhido. O agente pode adicionar ou atualizar uma tarefa
sem reenviar as demais. Ao terminar um trabalho, peça para limpar a lista: a
próxima tarefa começa em `#1` e o histórico continua disponível. Para descartar
pendências, indique quais tarefas cancelar.

Quando uma escolha depende de você, `ask_question` abre uma **Pergunta do modelo**.
Escolha uma opção (cada uma pode trazer uma descrição), escreva outra resposta
ou pressione **Esc** para pular. O modelo também pode fazer de 2 a 5 perguntas
num questionário com abas e uma revisão final. A resposta faz parte da conversa.
Só o diálogo de aprovação autoriza uma operação.
As duas ferramentas estão disponíveis na seleção padrão do terminal. Para
desativá-las, use `ciel --tools -ask_question,-tasklist`.

A extensão `question` faz uma pergunta por vez no terminal, independentemente de
`ask_question`. Para desativar só essa extensão, inclua `"-builtin:question"` em
[extensions](../packages/coding-agent/docs/settings.md).

Em Implementação, novas conversas já começam com `grep` para pesquisar texto,
`find` para localizar arquivos e `ls` para listar pastas. Se `ciel --continue`
recuperar uma seleção antiga, abra `/tools`, use Enter para ativar cada uma
que faltar e Esc para sair. A escolha fica salva naquele ramo.

`codemode` também faz parte da seleção padrão. O modelo escreve um script que
combina leituras e filtra resultados antes de devolvê-los; cada chamada do
script passa pela mesma política e aprovação. Em Análise e Planejamento, o
`ciel_consulta` só lê. Para desligar, use `ciel --tools -codemode` ou
`"defaultTools": ["-codemode"]` em `~/.ciel/agent/settings.json`. Uma lista
só de `+nome`/`-nome` ajusta a seleção padrão e mantém `ask_question`,
`tasklist`, `ciel_map` e `codemode`; uma lista com nomes simples define
exatamente as ferramentas.

## Modos da conversa

| Comando | Comportamento |
| --- | --- |
| `/ask` | Investiga e explica com base nas evidências. Somente leitura. |
| `/plan` | Investiga e apresenta um plano na conversa. Somente leitura. |
| `/build` | Permite editar e executar, sujeito às aprovações. É o padrão. |

Os comandos de modo não aceitam argumentos. Repetir o modo atual não grava
uma nova entrada. Use `/mode` para consultar a escolha sem alterá-la. O menu e
o rodapé usam os mesmos nomes em inglês; a conversa segue no idioma do usuário.

```sh
ciel prompt "/plan" "Como simplificar o parser?"
ciel prompt --continue "/build" "Implemente o primeiro passo"
```

Os comandos de modo e instruções são locais. A escolha acompanha o ramo ao
retomar a sessão ou navegar com `/tree`. Com a sessão livre, a troca é imediata.
Se houver trabalho em andamento, o rodapé e `/mode` mostram, por exemplo,
`build → plan (pending)`. O pedido inteiro termina com as
permissões anteriores, inclusive em novas tentativas e delegações. Esc interrompe
o pedido e aplica a troca depois de parar. O último modo válido vence; pedir o
modo ativo cancela a troca. Sair ou mudar de ramo descarta a pendência.
`/build` não executa o plano. Para isso, use `/plans execute` com a sessão livre.
Alterar instruções também exige a sessão livre.

Em Análise e Planejamento, o agente pode perguntar e organizar tarefas. Para investigar
o projeto, pode usar `read` e, mesmo que
estejam desativados em Implementação, `ls`, `find` e `grep`. Ao voltar à Implementação, só as
ferramentas que o modo ativou são desativadas. Se CodeMode
estiver ativo, `ciel_consulta` permite combinar leituras em JavaScript.
O shell, inclusive `!`, fica bloqueado nos dois modos de leitura.

O Ciel informa ao modelo o idioma do sistema (`LC_ALL`, `LC_MESSAGES` ou
`LANG`), a data e o shell. Para usar outro idioma só nele, abra com
`LC_ALL=en_US.UTF-8 ciel`. Consulte a [composição das instruções](ciel.md#modos-e-contexto)
para personalizar o prompt ou criar comandos próprios.

## Planos

Em Planejamento, o modelo entrega o plano em Markdown com fases numeradas e o
Ciel adapta a apresentação ao terminal: separadores de fase, etapas compactas e
tabelas largas convertidas em cartões verticais. Use:

| Comando | Efeito |
| --- | --- |
| `/plans open [nome ou caminho]` | Abre o plano indicado ou, sem argumento, o plano atual ou o seletor |
| `/plans save [nome]` | Grava na biblioteca pessoal do projeto |
| `/plans export [nome]` | Grava em `plan/` do projeto |
| `/plans` | Lista os planos salvos na biblioteca e em `plan/`; no terminal, abre o seletor |
| `/plans status` | Mostra os passos e o progresso sem chamar o modelo |
| `/plans revise [instrução]` | No terminal interativo, volta a Planejamento e pede a revisão do plano |
| `/plans execute [nome ou caminho]` | Troca para Implementação e inicia a execução. No terminal interativo, pede confirmação antes de começar |

Em sessões persistentes, o Ciel salva automaticamente a resposta final de
Planejamento quando ela traz um título `#` e fases numeradas (`## 1 — …`, o
formato pedido pelo prompt, ou `## Fase 1`) com conteúdo. A biblioteca pessoal fica em `~/.ciel/agent/projects/<hash>/plans/`.
Use `/plans` para consultar os arquivos em outra sessão do mesmo projeto.
Revisões diferentes preservam o original; repetir o plano não cria outra cópia.

Respostas interrompidas e sessões `--no-session` não geram salvamento automático.
`/plans save` continua disponível para outros formatos. Só `/plans export`
grava em `plan/` no projeto. Salvar não chama o modelo nem inicia a execução.

## Mapa do projeto

O `npm run build` dos primeiros passos já prepara o mapa. Se mudar o daemon Rust,
rode `npm run build:native` no checkout do Ciel.
Abra o Ciel na raiz do projeto e pergunte, por exemplo: “Quem depende de
`src/parser.ts`? Mostre o caminho até os testes.” Nos três modos,
o agente pode consultar `ciel_map` para localizar símbolos, seguir imports e
estimar o impacto de uma mudança. O índice só é criado na primeira consulta.

`ciel_map` atualiza o índice interno do Ciel sob demanda. Para atualizar os
relatórios em `project-map/out/`, use o gerador do próprio projeto. O arquivo
`map.sqlite` do perfil guarda também o histórico das últimas dez varreduras
com mudanças. Recriar o índice não recupera esse histórico.

Se você já sabe o caminho, peça uma leitura ou busca direta. Para descobrir
consumidores ou seguir uma cadeia de imports, peça `impact` ou `trace`.
Para saber quais documentos atualizar depois de mudar um arquivo, peça `docs`.
O mapa é estático: confirme as relações no código antes de remover um arquivo
sem consumidores conhecidos. Veja as [consultas e os limites](../contracts/README.md#mapa-do-projeto).

## Investigações em paralelo

Em Implementação, abra `ciel --tools +ciel_delegate` e peça, por
exemplo: “Delegue duas investigações: quem grava a sessão e quem lê o histórico?
Traga os arquivos que confirmam cada resposta.”

O Ciel executa até duas tarefas por vez, em lotes de até seis. Cada uma recebe
um pedido próprio e só pode usar leitores ativos da sessão. Por padrão usa o
modelo atual, até quatro turnos, 4.096 tokens de saída e 60 segundos.
**Esc** cancela o lote. **Ctrl+O** mostra as respostas na ordem dos pedidos,
inclusive após `--continue`. Veja os [limites e as métricas](../contracts/README.md#delegação).

Para confirmar se o modelo delegou, rode `ciel metrics` após o turno. Procure
o evento `ciel_delegate` e os eventos `subagent` ligados pelo mesmo `parentCall`.
O total da sessão já inclui o consumo dos filhos.

## Ramos e cópias

Escolha pelo que deve acontecer com o histórico, não pelo tamanho da conversa.

| Objetivo | Comando no terminal | Resultado |
|---|---|---|
| Experimentar outra resposta no mesmo arquivo | `/tree` | Escolha uma mensagem sua para recuperar o texto no editor e reenviar uma variante. Selecione uma resposta para continuar depois dela. O ramo anterior permanece acessível. |
| Comparar alternativas a partir do estado atual | `/clone` | Cria outra sessão com o ramo até a folha inclusive, sem os ramos irmãos. Exige uma folha e deixa o editor vazio. |
| Separar uma tarefa anterior | `/fork` | Escolha uma mensagem sua. A nova sessão recebe o caminho até **antes** dela e o texto volta ao editor. Edite e envie para iniciar a alternativa. |
| Reduzir o histórico enviado ao modelo | `/compact` | Resume o contexto antigo e conserva mensagens recentes na mesma sessão. Não apaga as entradas anteriores nem cria uma cópia. |
| Consultar o trabalho atual | `/summarize` | Mostra o resumo do ramo, incluindo a conversa recente, sem compactar. |
| Revisar antes de compactar | `/compact-review` | Abre o trecho a compactar no editor e pede confirmação antes de aplicá-lo. |

**Exemplo:** termine um diagnóstico em Análise. Use `/tree` para voltar à
resposta com as premissas comuns e `/clone` para iniciar uma comparação
independente a partir dela. Confira `/mode`, `/tasks` e
`/permissions` antes de trabalhar. Para mudar o pedido original, prefira
`/fork`. Para voltar à origem, use `/resume` e selecione a sessão original;
`--continue` pode abrir a cópia mais recente.

O modelo recebe o contexto projetado do ramo ativo, não todos os irmãos.
Ao sair de um ramo pelo `/tree`, é possível anexar um resumo ao destino.
Esse resumo traz informação do caminho abandonado, não mescla as duas árvores.
`/compact Preserve as decisões e os testes pendentes` orienta a síntese do
ramo atual. A compactação automática e `/compact` não pedem revisão.

### Resumo do trabalho atual

No terminal, com a sessão livre, `/summarize` mostra o resumo em Markdown
desde o início. Use as setas ou Page Up e Page Down para rolar e Enter ou Esc
para fechar. Não abre o editor, não compacta e não envia o resumo à conversa.
Funciona mesmo com uma conversa curta.

| Comando | Resultado |
|---|---|
| `/summarize` | Gera ou atualiza o resumo. Se estiver atual, só o exibe. |
| `/summarize Destaque os testes` | Pede uma nova síntese com esse foco. |
| `/summarize show` | Exibe o último texto salvo, sinalizando se estiver desatualizado. |
| `/summarize status` | Informa se o resumo existe, está atualizado ou aguarda envio. |
| `/summarize inject` | Inclui o resumo salvo como referência apenas no próximo pedido. |

**Para retomar depois:** gere o resumo com `/summarize` antes de sair. Na pasta
do projeto, reabra a conversa com `ciel --continue` ou escolha a sessão com
`ciel --resume`. Use `/summarize show` para reler o texto. Uma sessão nova
não herda o resumo de outra. Para guardar uma informação entre sessões, use
uma [nota do projeto](#histórico-e-memória-do-projeto).

A geração usa o modelo da conversa, considera as tarefas do ramo e limita o
texto a 8.192 caracteres. Normalmente, a atualização usa o resumo anterior e
as mensagens novas. Após uma compactação, parte do trecho compactado e das
mensagens preservadas. Uma edição de contexto invalida o resumo anterior.

`show`, `status` e `inject` não chamam o modelo. Se o resumo estiver
desatualizado, `inject` avisa, mas ainda agenda o texto salvo. Ele ocupa
contexto no próximo pedido, inclusive nas chamadas após ferramentas, sem virar
mensagem permanente. Gerar outro resumo, mudar de ramo ou reabrir a sessão
cancela o envio pendente. Para exportar em HTML sem chamar o modelo, use `/digest`.

### Revisar a compactação

Use `/compact-review Preserve as decisões e os testes pendentes` para conferir
apenas o trecho antigo a compactar. As mensagens recentes ficam fora da prévia
porque serão mantidas na íntegra. Edite se necessário e confirme **Apply
compaction?**. **Esc** ou **No** mantém o contexto. A geração da prévia consome
tokens mesmo se você não a aplicar. Se o histórico ainda couber inteiro na parte
recente, não há o que compactar.

O Ciel pede um resumo do trabalho autorizado, das restrições e das decisões
que ainda importam. Não trata sugestões como pendências. O limite padrão é de
8.192 caracteres, incluindo até oito arquivos alterados e quatro apenas lidos.
A lista prioriza as operações mais recentes concluídas com sucesso no trecho
resumido. Não é um `git diff`.
Se o texto passar do limite, o Ciel pede uma reescrita. Se ainda não couber,
não grava um resumo cortado.

```sh
ciel --continue --compaction-limit 4096
ciel --continue --compaction-model provedor/modelo
```

As opções valem para a execução atual e podem ser combinadas. O limite mínimo
é 1.024 caracteres. O modelo da conversa é o padrão. **Outro provedor receberá
o histórico a resumir** se você o escolher. O modelo da conversa não muda.
O [módulo de compactação](../packages/coding-agent/src/extensions/compaction.ts)
fornece as duas opções e `/compact-review`. As opções não afetam `/summarize`.
`--no-extensions` desativa as opções e os dois comandos das extensões, mas
mantém `/compact` e a compactação automática.

**O que acompanha o ramo:** modo efetivado, tarefas e escolhas registradas são
reconstruídos pelos ancestrais disponíveis. Uma intenção de modo pendente não
é copiada. Na mesma sessão, voltar para antes de uma concessão a torna inativa;
retomar um descendente ou compactar não a revoga. Outra sessão ou arquivo não
herda a autoridade do registro privado, mesmo com mensagens idênticas. Consulte
[os limites de segurança](../.github/SECURITY.md#confiança-perguntas-e-aprovações).

**O que não muda:** os comandos não isolam o diretório nem desfazem edições.
Com `CIEL_GIT_CHECKPOINT=1`, um fork anterior à mensagem pode oferecer uma
restauração separada por arquivo, não um retorno automático do Git. Confira
[os limites do checkpoint](ciel.md) e [as sessões do Pi](../packages/coding-agent/docs/sessions.md#choose-how-to-branch).

## Uma conversa em vários comandos

```sh
ciel prompt "Leia o README" "Qual é o caminho de entrada da CLI?"
ciel state --continue
ciel --continue
```

Cada mensagem entre aspas em `prompt` é um turno. O segundo turno recebe o
contexto do primeiro. Depois, `state --continue` mostra o estado em JSON e
`ciel --continue` abre a mesma conversa no terminal.

Passe as opções antes das mensagens. O prazo padrão é de cinco minutos por
turno. Ajuste com `--timeout 10m` ou pressione **Ctrl+C** para cancelar a
execução e descartar os turnos restantes.

## Histórico e memória do projeto

Para usar os comandos abaixo, não é preciso habilitar ferramentas no modelo.
Para o próprio agente consultar metadados e consumo do projeto, com o checkout
compilado, inicie um novo processo:

```sh
CIEL_GO_READERS=1 ciel
CIEL_GO_READERS=1 ciel --continue
CIEL_GO_READERS=1 ciel --tools -ciel_metrics  # manter apenas o histórico entre os leitores
```

Se o shell já exporta `CIEL_GO_READERS=1`, basta `ciel` ou `ciel --continue`.
Reinicie depois de mudar a variável. Não é preciso editar `settings.json`.
A seleção automática vale nos três modos com histórico persistente e seleção
padrão com `read`. Uma lista explícita substitui os padrões. Para desativar
ambos neste processo, use `CIEL_GO_READERS=0 ciel`.

Peça a lista de sessões e depois as métricas de uma delas. A consulta de
métricas pela ferramenta inclui todos os ramos. Antes de habilitar, confira
[o binário, os limites e a seleção por configuração](arquitetura/ferramentas-nativas.md).
Resultados de ferramentas podem chegar ao provedor.

`ciel history` e `ciel metrics` consultam as conversas salvas no diretório
atual e retornam JSON sem chamar o modelo. O SQLite já vem no binário Go.

1. Rode `ciel history` e copie o `sessionId` da conversa.
2. Use `ciel history <sessionId>` para ver a árvore. Cada nó tem um `id` e
   um `parentId` que aponta para a entrada anterior no ramo.
3. Compare `ciel metrics <sessionId>` (todos os ramos) com
   `ciel metrics --branch <id> <sessionId>` (apenas o caminho até esse nó).

O índice é atualizado a cada consulta. Se `partial` for `true`, a última
linha do JSONL estava incompleta. Repita a consulta após a gravação terminar.
`ciel history --rebuild` relê todos os JSONL do projeto e preserva as notas.

Cada diretório tem suas próprias notas, compartilhadas entre as conversas
desse diretório. Para guardar uma decisão e usá-la em um pedido:

```sh
printf '%s' 'Validar mudanças com npm run verify.' | ciel memory set testes
ciel memory list
ciel memory get testes
ciel prompt --memory testes "Qual verificação devo executar?"
ciel memory delete testes
```

`--memory` inclui a nota na primeira mensagem enviada ao provedor. Para usar
a nota sem salvar a conversa, combine `--memory` com `--no-session`. Excluir
a nota não apaga mensagens já enviadas. Veja o [contrato das consultas](../contracts/README.md#histórico-local).

## Digest da sessão

No terminal interativo, `/digest` cria `digest-*.html` na pasta privada do
projeto no perfil, `~/.ciel/agent/projects/<hash>/exports/`, e mostra o caminho.
Nada é gravado no diretório de trabalho. Para escolher outra pasta, use
`ciel digest --html --dir <pasta>`. O arquivo é o mesmo visualizador do `/export` — conversa
completa, árvore de ramos e busca — com a camada digest: métricas do ramo,
turnos com resultado, alertas do Guardian e botões que baixam o diálogo
filtrado em Markdown ou o relatório em JSON.

Na linha de comando:

```sh
ciel digest                              # Resumo no terminal
ciel digest --html --dir .               # Visualizador completo em arquivo privado
ciel digest --branch <entrada> <sessão>  # Ramo específico
```

Sem ID, a CLI escolhe a sessão mais recente do diretório e segue o ramo da
última entrada salva. O resumo no terminal mostra só contadores e alertas;
o HTML embute a conversa inteira, como o `/export` — revise antes de
compartilhar o arquivo ou os downloads. O
[digest](ciel.md#session-digest-export-para-revisão) roda localmente,
sem chamar um modelo.

## Aprovações

Ao apagar um arquivo versionado, por exemplo, o Ciel mostra o comando e o
alvo. **Permitir uma vez** autoriza só essa chamada. **Negar** impede novas tentativas no ramo,
inclusive depois de retomar a sessão. Para voltar a receber a pergunta, use
o comando `/reopen` com o identificador mostrado na recusa. Fechar o
seletor cancela apenas aquela chamada.

Em uma sessão salva, **Permitir diretório neste ramo** autoriza `write` e
`edit` nativos na pasta externa exibida e em suas subpastas. Por exemplo,
autorizar `/projetos/site/src` não autoriza `/projetos/site/test`. A opção
só aparece se o destino externo for o único motivo de revisão e a pasta
for elegível. Bash continua com revisão própria.

A permissão sobrevive à compactação e à retomada. Use `/permissions`
para ver os identificadores e `/revoke <id>` ou `/revoke all`
para retirar o acesso, inclusive de ramos que herdaram as mesmas concessões.
Isso não desfaz escritas anteriores.

Um `git commit` comum não pergunta; `--amend`, `-a` e todo `git push`
perguntam. Ao rodar um script com `bash arquivo.sh`, o Ciel lê o arquivo e
mostra a linha que motivou a pergunta. Veja as [regras](ciel.md#evolução-por-componente).

`ciel prompt` e `-p` podem reutilizar uma concessão válida, mas bloqueiam ações que ainda exigem aprovação. A política também
vale com `--no-extensions`. Se o avaliador estiver ausente, rode `npm run build:native`
na raiz do checkout. Consulte os [limites de confiança](../.github/SECURITY.md).

## Executor nativo experimental

Com [Rust e Cargo](testes.md) instalados, compile o executor e selecione as
ferramentas que devem usá-lo:

```sh
npm run build:native
CIEL_EXECUTOR=bash,grep,find ciel
CIEL_EXECUTOR=rust ciel            # todas as oito ferramentas padrão disponíveis
```

A seleção troca o executor das ferramentas já habilitadas. O padrão continua
sendo Node.js. O Bash do modelo tem prazo de 600 segundos; ajuste com
`CIEL_BASH_TIMEOUT_SECONDS` ou informe `timeout` na chamada.

`/changes` usa o executor nativo mesmo sem `CIEL_EXECUTOR`. Mostra o
estado local e compara commits com a consulta anterior no mesmo ramo. Requer
uma sessão ociosa em Implementação, projeto confiável e Bash ativo.
Para habilitar a ferramenta privilegiada no terminal local, configure
[a autenticação do sistema](../.github/SECURITY.md#operações-privilegiadas) e use
`ciel --tools +secure_sudo`.

## Onde ficam os dados

| Recurso | Caminho padrão |
| --- | --- |
| Credenciais | `~/.ciel/agent/auth.json` |
| Preferências e modelos | `~/.ciel/agent/settings.json` e `models.json` |
| Conversas por projeto | `~/.ciel/agent/sessions/` |
| Índices, notas e planos por projeto | `~/.ciel/agent/projects/<hash>/` |
| Preferências do projeto | `.ciel/settings.json` |

O perfil é próprio. O Ciel não importa automaticamente as credenciais do Pi.
Veja [configuração e provedores](../packages/coding-agent/README.md) e
[permissões de execução](../.github/SECURITY.md).
