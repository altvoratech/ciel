<p align="center">
  <img src="docs/ciel.svg" alt="Ciel" width="100%">
</p>

<p align="center">
  <strong>Agente de programação para o terminal Linux</strong><br>
  Explore o código, edite arquivos e rode comandos na mesma conversa.
</p>

<p align="center">
  <a href="#primeiros-passos">Primeiros passos</a> ·
  <a href="#comandos">Comandos</a> ·
  <a href="TESTING.md">Testes</a> ·
  <a href="docs/ciel.md">Arquitetura</a> ·
  <a href="TODO.md">Roadmap</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

O **Ciel** é um fork aberto do [Pi](https://github.com/earendil-works/pi)
para uso pessoal no Linux. A CLI roda diretamente do checkout compilado.
Você pode começar uma conversa no terminal, retomá-la em um script e acompanhar
os eventos em tempo real. A CLI funciona sem servidor HTTP e sem instalar o Pi.

## Primeiros passos

Você precisa de **Go 1.27.5+** com CGO e compilador C, **Node.js 22.19+**,
[Rust e Cargo](TESTING.md#preparar-o-checkout), Git, npm e GNU Make.
O primeiro build baixa os catálogos de modelos.

```sh
git clone https://github.com/altvoratech/ciel.git
cd ciel
npm ci --ignore-scripts
make ciel
export PATH="$PWD/.artifacts:$PATH"
ciel
```

O `export` vale para o terminal atual. Para abrir direto da raiz, use `./.artifacts/ciel`.

```text
ciel (Go) → terminal, impressão ou RPC → AgentSession (TypeScript) → sessão JSONL
                                      → política, mapa e executor (Go) → pi-env (Rust, mapa e executor)
ciel history, metrics e digest → leitura do histórico (Go)
```

O [SDK](packages/coding-agent/src/core/sdk.ts) monta a sessão. Só a
[AgentSession](packages/coding-agent/src/core/agent-session.ts) coordena a escrita
da árvore; [State](internal/session/state.go) é uma projeção de leitura. Política,
mapa e executor podem ficar ativos entre chamadas. Já
[ciel-bash-view](cmd/ciel-bash-view/src/main.rs) termina após analisar o script.
O [Makefile](Makefile) compila os binários, incluindo o [daemon local](packages/env/daemon/);
o [manifesto](package.json) define os oito pacotes TypeScript do build.
O webchat está pausado e é opcional. [Prioridade atual](TODO.md).

1. Digite `/login` para conectar seu provedor.
2. Abra `/model` e escolha um modelo disponível para sua conta.
3. Pressione **Ctrl+S** para usá-lo por padrão nas próximas conversas.

Para escolher um modelo só nesta execução, use, por exemplo,
`ciel --model google/gemini-2.5-flash`. Ao retomar uma conversa, o Ciel recupera
o modelo dela. Use `--continue --model provedor/id` para escolher outro.

### Usar `ciel` de qualquer diretório

Se `~/.local/bin` já está no `PATH`, você pode criar um link para o executável
uma vez, na raiz do checkout:

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/.artifacts/ciel" "$HOME/.local/bin/ciel"
```

Se o comando já existe, confira primeiro qual versão o terminal abre:

```sh
command -v ciel
realpath "$(command -v ciel)"
```

Se o segundo comando mostrar o caminho deste checkout seguido de
`/.artifacts/ciel`, basta recompilar e reabrir `ciel`. O link continua válido.
Para retomar a conversa, use `ciel --continue` no diretório do projeto.

Após mudanças locais, rode `make ciel-offline` para reutilizar os catálogos.
Para recompilar só o TypeScript da CLI, use `npm run build:ciel:offline`.
`make build` compila a CLI Go, a política e o visualizador Bash em Rust.
`make build-executor` inclui também o daemon Rust necessário para `ciel_map`,
`/ciel mudancas` e as ferramentas selecionadas por `CIEL_EXECUTOR`. Tanto
`make ciel` quanto `make ciel-offline` já incluem o daemon.
Para desenvolver, `./scripts/ciel-dev.sh` roda o TypeScript do código-fonte e,
antes de abrir, recompila só o Go e o Rust que mudaram (`make build-executor`,
menos de um segundo sem mudanças). Um erro de compilação interrompe a abertura,
em vez de rodar binários antigos de `.artifacts/`.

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
| Resumir a última conversa do projeto | `ciel digest` |
| Salvar o resumo do ramo aberto em HTML | `/digest` |
| Exportar a conversa completa | `/export` (HTML) ou `/export conversa.jsonl` |
| Baixar o diálogo filtrado do ramo atual | `/digest` → abra o HTML e clique em **↓ Markdown** |
| Listar as notas do projeto | `ciel memory list` |
| Incluir uma nota no próximo pedido | `ciel prompt --memory <chave> "mensagem"` |
| Fazer uma consulta sem salvar a conversa | `ciel prompt --no-session "Explique o Makefile"` |
| Acompanhar eventos em JSONL | `ciel prompt --continue --json "Mostre os testes relevantes"` |
| Consultar o modo do ramo | `/ciel modo status` |
| Ligar ou desligar as instruções da família do modelo | `/ciel instrucoes on` ou `/ciel instrucoes off` |
| Reabrir uma recusa no ramo atual | `/ciel reabrir <id>` no terminal |
| Consultar as tarefas do ramo sem chamar o modelo | `/tarefas` |
| Trocar de modo direto | `/analise`, `/plan` ou `/build` |
| Abrir o plano atual | `/plano` |
| Ver os passos do plano em acompanhamento | `/plano status` |
| Salvar o plano manualmente com outro nome | `/plano salvar [nome]` |
| Exportar o plano para `plan/` do projeto | `/plano exportar` |
| Listar e abrir planos salvos | `/planos` |
| Revisar ou executar um plano | `/plano revisar` ou `/plano executar` |
| Ver mudanças Git sem chamar o modelo | `/ciel mudancas` na raiz do projeto, após `make build-executor` |
| Ver TTFB, retries e travamentos do último run | `/ciel trace`, ou `npm run trace` no checkout |

### Acompanhar o trabalho no terminal

Na inicialização, `[Skills] 78 · on demand` indica quantas skills foram
descobertas. **Ctrl+O** abre a lista. O modelo pode buscar uma skill pela
tarefa ou pelo nome. No menu `/`, as skills ficam agrupadas em `skill:` com a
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

No Bash do modelo, `echo 'ok' | tail -1` aparece como `print('ok') → últimas 1`,
com o resultado de cada etapa e o tempo do pipeline inteiro. **Ctrl+O** mostra
o Bash original, incluindo o prefixo configurado. O diálogo de aprovação
sempre usa o comando original. [Veja quais scripts têm medição por comando](docs/ciel.md#visualização-do-bash).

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
`/ciel trace` mostra o último run, e `npm run trace -- [--follow] [--run <id>]
[--json] [sessão]` lê o detalhe da sessão mais recente do diretório.
`CIEL_TRACE_PAYLOAD=1` grava também o payload enviado ao provedor em
`<sessão>.payload.ndjson`.

**Pedido** conta as chamadas com resultado no ramo atual desde a última
mensagem do usuário. Mostra erros, duração ao terminar e custo estimado
quando disponível. Cada resposta final também recebe no transcript uma linha
com duração, tokens, chamadas, erros e custo do pedido, inclusive ao retomar a
sessão. Os totais de tokens e custo acumulam a sessão inteira.

Em trabalhos com várias etapas, o modelo pode usar `tasklist`. O terminal
mostra o histórico em árvore na conversa e um painel compacto acima do editor
com as tarefas abertas, o andamento e o progresso. O painel fica oculto quando
todas as tarefas terminam; o histórico permanece acessível. Use `/tarefas`
para ver a lista completa, inclusive as bloqueadas, numa sobreposição rolável
(setas e PageUp/PageDown). Cada ramo recupera a própria lista com `/tree` e
`--continue`.

Quando uma escolha depende de você, `ask_question` abre uma **Pergunta do modelo**.
Escolha uma opção (cada uma pode trazer uma descrição), escreva outra resposta
ou pressione **Esc** para pular. O modelo também pode fazer de 2 a 5 perguntas
num questionário com abas e uma revisão final. A resposta faz parte da conversa.
Só o diálogo de aprovação autoriza uma operação.
As duas ferramentas estão disponíveis na seleção padrão do terminal. Para
desativá-las, use `ciel --tools -ask_question,-tasklist`.

`codemode` também faz parte da seleção padrão. O modelo escreve um script que
combina leituras e filtra resultados antes de devolvê-los; cada chamada do
script passa pela mesma política e aprovação. Em Análise e Planejamento, o
`ciel_consulta` só lê. Para desligar, use `ciel --tools -codemode` ou
`"defaultTools": ["-codemode"]` em `~/.ciel/agent/settings.json`. Uma lista
só de `+nome`/`-nome` ajusta a seleção padrão e mantém `ask_question`,
`tasklist`, `ciel_map` e `codemode`; uma lista com nomes simples define
exatamente as ferramentas.

### Modos da conversa

| Comando | Comportamento |
| --- | --- |
| `/analise` ou `/ciel modo analise` | Investiga e explica com base nas evidências. Somente leitura. |
| `/plan` ou `/ciel modo plan` | Investiga e apresenta um plano na conversa. Somente leitura. |
| `/build` ou `/ciel modo build` | Permite executar o plano, sujeito às aprovações. É o padrão. |

Os comandos diretos `/analise`, `/plan` e `/build` fazem o mesmo que `/ciel modo
<x>`: não aceitam argumento e repetir o modo atual não grava nada. Os nomes
exibidos na interface também funcionam: `planejamento` e `implementacao`.

```sh
ciel prompt "/ciel modo plan" "Como simplificar o parser?"
ciel prompt --continue "/ciel modo build" "Implemente o primeiro passo"
```

Os comandos de modo e instruções são locais. A escolha acompanha o ramo ao
retomar a sessão ou navegar com `/tree`. Mude de modo com a sessão ociosa.
Em Análise e Planejamento, o agente pode perguntar e organizar tarefas. Para investigar
o projeto, pode usar `read` e, mesmo que
estejam desativados em Implementação, `ls`, `find` e `grep`. Ao voltar à Implementação, só as
ferramentas que o modo ativou são desativadas. Se CodeMode
estiver ativo, `ciel_consulta` permite combinar leituras em JavaScript.
O shell, inclusive `!`, fica bloqueado nos dois modos de leitura.

O Ciel informa ao modelo o idioma do sistema (`LC_ALL`, `LC_MESSAGES` ou
`LANG`), a data e o shell. Para usar outro idioma só nele, abra com
`LC_ALL=en_US.UTF-8 ciel`. Consulte a [composição das instruções](docs/ciel.md#modos-e-contexto)
para personalizar o prompt ou criar comandos próprios.

### Planos

Em Planejamento, o modelo entrega o plano em Markdown com fases numeradas e o
Ciel adapta a apresentação ao terminal: separadores de fase, etapas compactas e
tabelas largas convertidas em cartões verticais. Use:

| Comando | Efeito |
| --- | --- |
| `/plano` | Abre o plano atual ou o seletor de planos salvos |
| `/plano salvar [nome]` | Grava na biblioteca pessoal do projeto |
| `/plano exportar [nome]` | Grava em `plan/` do projeto |
| `/planos` | Lista planos da biblioteca e da pasta `plan/` do projeto |
| `/plano revisar [instrução]` | Volta a Planejamento e pede a revisão do plano |
| `/plano executar [nome ou caminho]` | Pede confirmação, troca para Implementação e inicia a execução |

Em sessões persistentes, o Ciel salva automaticamente a resposta final de
Planejamento quando ela traz um título `#` e fases numeradas (`## 1 — …`, o
formato pedido pelo prompt, ou `## Fase 1`) com conteúdo. A biblioteca pessoal fica em `~/.ciel/agent/projects/<hash>/plans/`.
Use `/planos` para consultar os arquivos em outra sessão do mesmo projeto.
Revisões diferentes preservam o original; repetir o plano não cria outra cópia.

Respostas interrompidas e sessões `--no-session` não geram salvamento automático.
`/plano salvar` continua disponível para outros formatos. Só `/plano exportar`
grava em `plan/` no projeto. Salvar não chama o modelo nem inicia a execução.

### Mapa do projeto

O `make ciel` dos primeiros passos já prepara o mapa. Se mudar o daemon Rust,
rode `make build-executor` no checkout do Ciel.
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
O mapa é estático: confirme as relações no código antes de remover um arquivo
sem consumidores conhecidos. Veja as [consultas e os limites](contracts/README.md#mapa-do-projeto).

### Investigações em paralelo

Em Implementação, abra `ciel --tools +ciel_delegate,+grep,+find,+ls` e peça, por
exemplo: “Delegue duas investigações: quem grava a sessão e quem lê o histórico?
Traga os arquivos que confirmam cada resposta.”

O Ciel executa até duas tarefas por vez, em lotes de até seis. Cada uma recebe
um pedido próprio e só pode usar leitores ativos da sessão. Por padrão usa o
modelo atual, até quatro turnos, 4.096 tokens de saída e 60 segundos.
**Esc** cancela o lote. **Ctrl+O** mostra as respostas na ordem dos pedidos,
inclusive após `--continue`. Veja os [limites e as métricas](contracts/README.md#delegação).

Para confirmar se o modelo delegou, rode `ciel metrics` após o turno. Procure
o evento `ciel_delegate` e os eventos `subagent` ligados pelo mesmo `parentCall`.
O total da sessão já inclui o consumo dos filhos.

### Uma conversa em vários comandos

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

### Histórico e memória do projeto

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
printf '%s' 'Validar mudanças com make verify.' | ciel memory set testes
ciel memory list
ciel memory get testes
ciel prompt --memory testes "Qual verificação devo executar?"
ciel memory delete testes
```

`--memory` inclui a nota na primeira mensagem enviada ao provedor. Para usar
a nota sem salvar a conversa, combine `--memory` com `--no-session`. Excluir
a nota não apaga mensagens já enviadas. Veja o [contrato das consultas](contracts/README.md#histórico-local).

### Digest da sessão

No terminal interativo, `/digest` cria `digest-*.html` na raiz do projeto
(o diretório de trabalho da sessão, não a pasta das sessões) e mostra o caminho. O arquivo é o mesmo visualizador do `/export` — conversa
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
[digest](docs/ciel.md#session-digest-export-para-revisão) roda localmente,
sem chamar um modelo.

### Aprovações

Ao apagar um arquivo versionado, por exemplo, o Ciel mostra o comando e o
alvo. **Permitir uma vez** autoriza só essa chamada. **Negar** impede novas tentativas no ramo,
inclusive depois de retomar a sessão. Para voltar a receber a pergunta, use
o comando `/ciel reabrir` com o identificador mostrado na recusa. Fechar o
seletor cancela apenas aquela chamada.

`ciel prompt` e `-p` bloqueiam ações que exigem aprovação. A política também
vale com `--no-extensions`. Se o avaliador estiver ausente, rode `make build`
na raiz do checkout. Consulte os [limites de confiança](SECURITY.md).

### Executor nativo experimental

Com [Rust e Cargo](TESTING.md) instalados, compile o executor e selecione as
ferramentas que devem usá-lo:

```sh
make build-executor
CIEL_EXECUTOR=bash,grep,find ciel
CIEL_EXECUTOR=rust ciel            # todas as oito ferramentas padrão disponíveis
```

A seleção troca o executor das ferramentas já habilitadas. O padrão continua
sendo Node.js. O Bash do modelo tem prazo de 600 segundos; ajuste com
`CIEL_BASH_TIMEOUT_SECONDS` ou informe `timeout` na chamada.

`/ciel mudancas` usa o executor nativo mesmo sem `CIEL_EXECUTOR`. Mostra o
estado local e compara commits com a consulta anterior no mesmo ramo. Requer
uma sessão ociosa em Implementação, projeto confiável e Bash ativo.
Para habilitar a ferramenta privilegiada no terminal local, configure
[a autenticação do sistema](SECURITY.md#operações-privilegiadas) e use
`ciel --tools +secure_sudo`.

### Onde ficam os dados

| Recurso | Caminho padrão |
| --- | --- |
| Credenciais | `~/.ciel/agent/auth.json` |
| Preferências e modelos | `~/.ciel/agent/settings.json` e `models.json` |
| Conversas por projeto | `~/.ciel/agent/sessions/` |
| Índices, notas e planos por projeto | `~/.ciel/agent/projects/<hash>/` |
| Preferências do projeto | `.ciel/settings.json` |

O perfil é próprio. O Ciel não importa automaticamente as credenciais do Pi.
Veja [configuração e provedores](packages/coding-agent/README.md) e
[permissões de execução](SECURITY.md).

## Como funciona hoje

**Go** inicia o terminal, avalia as operações e controla `state` e `prompt` pelo protocolo RPC.
Também executa `history`, `metrics`, `digest` e `memory` diretamente no computador.
**TypeScript** fornece a interface interativa, os provedores, as ferramentas
e a gravação das conversas. O cliente **Go** mantém um processo **Rust** por
sessão que usa o executor nativo.

## Webchat local

O desenvolvimento da interface web está pausado. A autenticação do cliente
local continua pendente. Veja os [limites atuais](SECURITY.md#servidor-local).

Depois dos primeiros passos, na raiz do checkout:

```sh
npm --prefix web ci --ignore-scripts
make build-web
.artifacts/ciel-server
```

Abra a URL `http://127.0.0.1:…` impressa no terminal. Use `-port 4179` para
fixar a porta. O [webchat](web/README.md) lista as conversas do terminal
do projeto atual. Para voltar ao terminal, use `ciel --resume` na pasta
do projeto. Finalize o turno antes de alternar de interface.

## Desenvolvimento

```sh
make ciel-offline        # Recompila a CLI com os catálogos locais
npm run investigate      # Compara investigações offline com a CLI compilada
make test-integration    # Compila Go e Rust e simula uma conversa com ferramentas
make verify-cli          # Verificações da CLI, sem dependências da web
make verify              # Inclui a web após npm --prefix web ci --ignore-scripts
make coverage            # Mede testes Go e execução da CLI separadamente
```

O teste de integração e o [ensaio de investigação](TESTING.md#ensaio-da-fase-7)
usam um provedor local e perfis temporários. O ensaio compara leituras, mapa e
delegação em 14 sessões com chamadas e respostas prescritas. Veja também as
[medições do checkout antes e depois da redução](TESTING.md#base-reduzida).
Para preparar o ambiente Rust, reproduzir falhas ou ler os relatórios,
consulte o [guia de testes](TESTING.md).

[Contribuição](CONTRIBUTING.md) · [Contratos](contracts/README.md) · [Licença MIT](LICENSE)
