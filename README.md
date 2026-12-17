<p align="center">
  <img src="docs/ciel.svg" alt="Ciel" width="100%">
</p>

<p align="center">
  <strong>Agente de programação para o terminal e o navegador</strong><br>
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

O **Ciel** é um fork independente do [Pi](https://github.com/earendil-works/pi).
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
npm run build
make build
export PATH="$PWD/.artifacts:$PATH"
ciel
```

O `export` vale para o terminal atual. Para abrir direto da raiz, use `./.artifacts/ciel`.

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

Após mudanças locais, rode `npm run build:offline` e `make build` na raiz
do Ciel. O primeiro atualiza a interface e a sessão com os catálogos locais;
o segundo compila a CLI Go, a política e o visualizador Bash em Rust.
Se também precisar do daemon Rust, use `make build-executor` no lugar de
`make build`.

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
| Consultar as tarefas do ramo sem chamar o modelo | `/ciel tarefas` |
| Ver mudanças Git sem chamar o modelo | `/ciel mudancas` na raiz do projeto, após `make build-executor` |

### Acompanhar o trabalho no terminal

Na inicialização, `[Skills] 78 · sob demanda` indica quantas skills foram
descobertas. **Ctrl+O** abre a lista. O modelo pode buscar uma skill pela
tarefa ou pelo nome. Para escolher uma diretamente, use `/skill:nome`.

Cada chamada nativa mostra o comando ou alvo e o estado da execução. Quando o
modelo informa uma finalidade, ela aparece acima da operação. **OK** indica
que a ferramenta terminou sem erro. Uma busca com zero resultados também pode
terminar com **OK**.

`read` indica quantas linhas retornou e avisa se há mais conteúdo. `ciel_map`
mostra os totais do projeto ou uma prévia dos resultados. Clique em uma chamada
ou use **Ctrl+O** para expandir os detalhes, inclusive após `ciel --continue`.

No Bash do modelo, `echo 'ok' | tail -1` aparece como `print('ok') → últimas 1`,
com o resultado de cada etapa e o tempo do pipeline inteiro. **Ctrl+O** mostra
o Bash original, incluindo o prefixo configurado. O diálogo de aprovação
sempre usa o comando original. [Veja quais scripts têm medição por comando](docs/ciel.md#visualização-do-bash).

O rodapé acompanha o turno, a resposta do modelo, as ferramentas em execução
e a espera por aprovação. `+~` indica uma estimativa de tokens durante a
resposta. Após 45 segundos sem atualização do modelo, o terminal avisa e
continua aguardando. Ajuste o intervalo com `CIEL_STALL_WARN_MS` ou use `0`
para desativar o aviso.

**Pedido** conta as chamadas com resultado no ramo atual desde a última
mensagem do usuário. Mostra erros, duração ao terminar e custo estimado
quando disponível. Os totais de tokens e custo acumulam a sessão inteira.

Em trabalhos com várias etapas, o modelo pode usar `tasklist`. O terminal
mostra o progresso e a tarefa atual, por exemplo **Tarefas: 1/3 · Em andamento ·
Conferir consumidores**. Use `/ciel tarefas` para ver a lista completa, inclusive
as tarefas bloqueadas. Cada ramo recupera a própria lista com `/tree` e `--continue`.

Quando uma escolha depende de você, `ask_question` abre uma **Pergunta do modelo**.
Escolha uma opção, escreva outra resposta ou pressione **Esc** para pular.
A resposta faz parte da conversa. Só o diálogo de aprovação autoriza uma operação.
As duas ferramentas estão disponíveis na seleção padrão do terminal. Para
desativá-las, use `ciel --tools -ask_question,-tasklist`.

### Modos da conversa

| Comando | Comportamento |
| --- | --- |
| `/ciel modo analise` | Investiga e explica com base nas evidências. Somente leitura. |
| `/ciel modo plan` | Investiga e apresenta um plano na conversa. Somente leitura. |
| `/ciel modo build` | Permite executar o plano, sujeito às aprovações. É o padrão. |

```sh
ciel prompt "/ciel modo plan" "Como simplificar o parser?"
ciel prompt --continue "/ciel modo build" "Implemente o primeiro passo"
```

Os comandos de modo e instruções são locais. A escolha acompanha o ramo ao
retomar a sessão ou navegar com `/tree`. Mude de modo com a sessão ociosa.
Em Análise e Plan, o agente pode perguntar e organizar tarefas. Para investigar
o projeto, pode usar `read` e, mesmo que
estejam desativados no Build, `ls`, `find` e `grep`. Ao voltar ao Build, só as
ferramentas que o modo ativou são desativadas. Se CodeMode
estiver ativo, `ciel_consulta` permite combinar leituras em JavaScript.
O shell, inclusive `!`, fica bloqueado.

### Mapa do projeto

Com Rust e Cargo instalados, rode `make build-executor` no checkout do Ciel.
Abra o Ciel na raiz do projeto e pergunte, por exemplo: “Quem depende de
`src/parser.ts`? Mostre o caminho até os testes.” Em Análise, Plan e Build,
o agente pode consultar `ciel_map` para localizar símbolos, seguir imports e
estimar o impacto de uma mudança. O índice só é criado na primeira consulta.

`ciel_map` atualiza o índice interno do Ciel sob demanda. Para atualizar os
relatórios em `project-map/out/`, use o gerador do próprio projeto. O arquivo
`map.sqlite` do perfil guarda também o histórico das últimas dez varreduras
com mudanças. Recriar o índice não recupera esse histórico.

O mapa é estático. Confirme as relações no código antes de remover um arquivo
sem consumidores conhecidos. Veja as [consultas e os limites](contracts/README.md#mapa-do-projeto).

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
alvo. **Permitir** vale uma vez. **Negar** impede novas tentativas no ramo,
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
uma sessão ociosa em Build, projeto confiável e Bash ativo.
Para habilitar a ferramenta privilegiada no terminal local, configure
[a autenticação do sistema](SECURITY.md#operações-privilegiadas) e use
`ciel --tools +secure_sudo`.

### Onde ficam os dados

| Recurso | Caminho padrão |
| --- | --- |
| Credenciais | `~/.ciel/agent/auth.json` |
| Preferências e modelos | `~/.ciel/agent/settings.json` e `models.json` |
| Conversas por projeto | `~/.ciel/agent/sessions/` |
| Índices e notas por projeto | `~/.ciel/agent/projects/<hash>/` |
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
npm run build:offline    # Recompila o TypeScript com os catálogos locais
make test-integration    # Compila Go e Rust e simula uma conversa com ferramentas
make verify              # Verifica Go, TypeScript e Rust
make coverage            # Mede testes Go e execução da CLI separadamente
```

O teste de integração usa um provedor local e um perfil temporário.
Para preparar o ambiente Rust, reproduzir falhas ou ler os relatórios,
consulte o [guia de testes](TESTING.md).

[Contribuição](CONTRIBUTING.md) · [Contratos](contracts/README.md) · [Licença MIT](LICENSE)
