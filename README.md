<p align="center">
  <img src="docs/ciel.svg" alt="Ciel" width="100%">
</p>

<p align="center">
  <strong>Agente de programação para o terminal Linux</strong><br>
  Explore o código, edite arquivos e rode comandos na mesma conversa.
</p>

<p align="center">
  <a href="#primeiros-passos">Primeiros passos</a> ·
  <a href="docs/uso.md">Guia de uso</a> ·
  <a href="docs/testes.md">Testes</a> ·
  <a href="docs/ciel.md">Arquitetura</a> ·
  <a href="docs/roteiro.md">Roadmap</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

O **Ciel** é um fork aberto do [Pi](https://github.com/earendil-works/pi) para
Linux. Os comandos são em inglês e o Ciel detecta o idioma da conversa pelo
ambiente. Você pode começar no terminal, retomar em um script e acompanhar os
eventos em tempo real. O Ciel roda do checkout compilado, sem servidor HTTP e
sem instalar o Pi.

É um projeto pessoal em desenvolvimento: não há pacotes nem versões publicadas.

## O que ele faz

- **Três modos:** Análise e Planejamento só leem; Implementação edita e executa.
- **Aprovações:** uma política em Go avalia as operações do agente e pede
  confirmação nas que podem causar perda. Ela não isola o processo: veja os
  [limites de segurança](.github/SECURITY.md).
- **Planos:** salve, revise e execute um plano por etapas, com acompanhamento.
- **Mapa do projeto:** descubra quem usa um arquivo e o que uma mudança afeta.
- **Histórico local:** navegue pelos ramos da conversa, consulte o consumo e
  exporte um resumo em HTML ou Markdown.
- **Vários provedores:** conecte sua conta ou chave e troque de modelo com `/model`.

## Primeiros passos

Você precisa de Go com CGO e compilador C, Node.js, npm, `rustup` e Git.
A compilação exige as [versões fixadas](docs/testes.md#versões-fixadas) e avisa quando a sua é outra.
O primeiro build baixa os catálogos de modelos.

```sh
git clone https://github.com/altvoratech/ciel.git
cd ciel
npm ci --ignore-scripts
npm run build
export PATH="$PWD/bin:$PATH"
ciel
```

O `export` vale para o terminal atual. Para abrir direto da raiz, use `./bin/ciel`.

Na primeira vez:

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
ln -s "$PWD/bin/ciel" "$HOME/.local/bin/ciel"
```

Se o comando já existe, confira primeiro qual versão o terminal abre:

```sh
command -v ciel
realpath "$(command -v ciel)"
```

Se o segundo comando mostrar o caminho deste checkout seguido de
`/bin/ciel`, basta recompilar e reabrir `ciel`. O link continua válido.
Se o link aponta para o diretório anterior deste checkout, atualize-o após a compilação com `ln -sfn "$PWD/bin/ciel" "$HOME/.local/bin/ciel"`. Os executáveis ficam em `bin/`; o catálogo gerado e os intermediários de `ciel-bash-view` ficam em `build/`.
Para retomar a conversa, use `ciel --continue` no diretório do projeto.

## Comandos essenciais

| Quero… | Comando |
| --- | --- |
| Abrir o terminal interativo | `ciel` |
| Retomar a última conversa do projeto | `ciel --continue` |
| Escolher uma conversa anterior | `ciel --resume` |
| Perguntar sem abrir o terminal interativo | `ciel prompt "Explique o package.json"` |
| Só investigar | `/ask` |
| Planejar antes de mudar | `/plan` |
| Voltar a editar e executar | `/build` |
| Consultar o modo atual e a troca pendente | `/mode` |
| Abrir a lista de planos salvos | `/plans` |
| Ver as tarefas em andamento | `/tasks` |
| Consultar o trabalho atual sem compactar | [`/summarize`](docs/uso.md#resumo-do-trabalho-atual) |
| Reler o resumo salvo sem chamar o modelo | `/summarize show` |
| Reduzir o contexto antigo | `/compact` ou [`/compact-review`](docs/uso.md#revisar-a-compactação) para revisar antes |
| Exportar o relatório da conversa em HTML | `/digest` |

O [guia de uso](docs/uso.md) traz todos os comandos, os planos, a memória do
projeto, as aprovações e onde ficam os dados.

Para descobrir o que já existe e o que exige ativação, veja o
[catálogo de capacidades](docs/arquitetura/ferramentas-nativas.md). Por exemplo,
`ciel history` é um comando local. Com `CIEL_GO_READERS=1 ciel`, a seleção padrão de uma sessão salva inclui `ciel_history` e `ciel_metrics` sem `--tools`.
Para localizar uma implementação, veja [onde fica cada função do núcleo](docs/arquitetura/runtime-pi.md#onde-fica-cada-função-do-núcleo).
O [mapa da arquitetura](docs/arquitetura/README.md), as [decisões](docs/decisoes/README.md)
e as [investigações](docs/investigacoes/README.md) explicam as escolhas do projeto.

## Como funciona hoje

**Go** inicia o terminal, avalia as operações e controla `state` e `prompt` pelo protocolo RPC.
Também executa `history`, `metrics`, `digest` e `memory` diretamente no computador.
**TypeScript** fornece a interface interativa, os provedores, as ferramentas
e a gravação das conversas. O cliente **Go** mantém um processo **Rust** por
sessão que usa o executor nativo.

```text
ciel (Go) → terminal, impressão ou RPC → AgentSession (TypeScript) → sessão JSONL
                                      → política, mapa e executor (Go) → pi-env (Rust, mapa e executor)
ciel history, metrics e digest → leitura do histórico (Go)
```

O [SDK](packages/coding-agent/src/core/sdk.ts) monta a sessão. Só a
[AgentSession](packages/coding-agent/src/core/session/agent-session.ts) coordena a escrita
da árvore; [State](go/internal/session/state.go) é uma projeção de leitura. Política,
mapa e executor podem ficar ativos entre chamadas. Já
[ciel-bash-view](rust/crates/bash-view/src/main.rs) termina após analisar o script.
O [executor de tarefas](scripts/tasks.mjs) compila os binários, incluindo o [daemon local](rust/crates/env/);
o [manifesto](package.json) define os oito pacotes TypeScript do build.
O webchat está pausado e é opcional. [Prioridade atual](docs/roteiro.md).

## Webchat local

O desenvolvimento da interface web está pausado. A autenticação do cliente
local continua pendente. Veja os [limites atuais](.github/SECURITY.md#servidor-local).

Depois dos primeiros passos, na raiz do checkout:

```sh
npm --prefix web ci --ignore-scripts
npm run build:web
bin/ciel-server
```

Abra a URL `http://127.0.0.1:…` impressa no terminal. Use `-port 4179` para
fixar a porta. O [webchat](web/README.md) lista as conversas do terminal
do projeto atual. Para voltar ao terminal, use `ciel --resume` na pasta
do projeto. Finalize o turno antes de alternar de interface.

## Desenvolvimento

Após mudanças locais, rode `npm run build:offline` para reutilizar os catálogos.
Para recompilar só o TypeScript da CLI, use `npm run build:ts`.
`npm run build:native` compila a CLI Go, a política, o visualizador Bash em Rust
e o daemon Rust necessário para `ciel_map`, `/changes` e as ferramentas selecionadas por `CIEL_EXECUTOR`. Tanto
`npm run build` quanto `npm run build:offline` já incluem o daemon.
Para desenvolver, `npm run dev` roda o TypeScript do código-fonte sem gerar o
bundle. Ele chama `./scripts/ciel-dev.sh`, que recompila só o Go e o Rust que
mudaram (`npm run build:native`, menos de um segundo sem mudanças). Um erro de
compilação interrompe a abertura em vez de usar binários antigos de `bin/`.

```sh
npm run dev               # Abre a CLI a partir do código-fonte
npm run dev -- --no-session --no-tools  # Passa opções para a CLI
npm run dev:trace         # Terminal 1: Ciel com captura privada e telemetria do Pi
npm run trace:live        # Terminal 2: acompanha a sessão no mesmo diretório
npm run trace:live -- --full  # Mostra o texto completo de cada item novo
npm run trace             # Consulta eventos sem abrir o conteúdo privado
npm run test:go           # Testa Go sem abrir a CLI nem gerar o bundle
npm run test:rust         # Testa Rust
node scripts/tasks.mjs test:go test:rust  # Várias tarefas, sem repetir o que têm em comum
npm run build:offline     # Recompila a CLI com os catálogos locais
npm run investigate      # Compara investigações offline com a CLI compilada
npm run test:integration  # Compila Go e Rust e simula uma conversa com ferramentas
npm run test:dev          # A mesma simulação no código-fonte, como em npm run dev
npm run verify:cli        # Verificações da CLI, sem dependências da web
npm run verify            # Inclui a web após npm --prefix web ci --ignore-scripts
npm run coverage          # Mede testes Go e execução da CLI separadamente
```

Use `npm run dev:trace` somente para depuração: o conteúdo fica em disco junto
da sessão, inclusive argumentos e resultados de ferramentas. Não compartilhe o
`.payload.ndjson`. A captura exige uma sessão salva. Veja [seleção de sessão,
privacidade e diagnóstico](docs/uso.md#acompanhar-o-trabalho-no-terminal).

O teste de integração e o [ensaio de investigação](docs/testes.md#ensaio-da-fase-7)
usam um provedor local e perfis temporários. O ensaio compara leituras, mapa e
delegação em 14 sessões com chamadas e respostas prescritas. Veja também as
[medições do checkout antes e depois da redução](docs/testes.md#base-reduzida).
Para preparar o ambiente Rust, reproduzir falhas ou ler os relatórios,
consulte o [guia de testes](docs/testes.md). Os [hooks do Git](docs/testes.md#hooks-do-git)
barram commits e pushes com erro ou sem o documento correspondente.

[Contribuição](.github/CONTRIBUTING.md) · [Contratos](contracts/README.md) · [Licença MIT](LICENSE)
