# Testes do Ciel

O caminho mais curto para testar uma conversa completa é `make test-integration`.
Ele compila os binários Go, abre a CLI TypeScript e usa um modelo simulado
em `127.0.0.1`. As ferramentas leem e escrevem arquivos reais em um diretório
temporário. O teste cria suas próprias credenciais e não consome tokens.

## Preparar o checkout

Execute os comandos na raiz. Use Go 1.27.5+, Node.js 22.19+, npm, GNU Make e
um shell POSIX. Para `-race`, use uma plataforma compatível, CGO e um compilador C.
Para o executor, instale Cargo e a [versão de Rust fixada no projeto](packages/env/daemon/rust-toolchain.toml).

```sh
npm ci --ignore-scripts
npm run build
make verify
```

A primeira instalação, a obtenção dos catálogos e a compilação do daemon podem
precisar de rede. Após mudar TypeScript, rode `npm run build:offline` para
atualizar `dist/` com os dados locais. `make build` recompila apenas Go.

## Escolher a suíte

| Comando | Quando usar |
| --- | --- |
| `make test-go` | Argumentos da CLI, configuração, protocolo RPC e servidor local. |
| `make test-race` | Mudanças em concorrência, cancelamento ou encerramento de processos Go. |
| `make test-integration` | Conversa, ferramentas, seleção de modelo e retomada entre Go e TypeScript. |
| `make test-rust` | Testes do daemon via `cargo test --locked`. |
| `make test-contract` | Compilação do daemon, comparação de `read` e quatro suítes de `packages/env`. |
| `make test` | Go, Rust, contratos e integração. |
| `make check` | Formatação Go, `go vet` e `npm run check`. |
| `make verify` | `check`, `test-race`, `test-rust`, `test-contract` e `test-integration`. |
| `make coverage` | Cobertura dos testes Go e da CLI instrumentada, em relatórios separados. |

`make verify` cobre a migração do Ciel. A suíte mais ampla de `packages/*`
usa `./test.sh` e precisa de `rg` e `fd` no `PATH`. Consulte as
[regras de testes](AGENTS.md) para os aplicativos e as suítes herdadas.

## O que deve acontecer

### CLI e sessão

O [teste de integração](scripts/ciel-smoke.mjs) cria dois perfis temporários,
com credenciais distintas. O provedor deve receber a chave fictícia do Ciel.
O teste verifica o canal de atualização e executa a seguinte sequência:

1. A CLI TypeScript escreve e lê `sample.txt`, recebe `smoke-ok` e salva a sessão.
2. `ciel state --continue` recupera o mesmo ID, arquivo e número de mensagens
   sem aumentar a contagem de chamadas ao modelo.
3. `ciel prompt` envia dois turnos. O provedor recebe o primeiro no contexto
   do segundo. Uma conversa com `--no-session` começa sem esse histórico.
4. `--json` entrega eventos até `agent_settled`, sem respostas internas do RPC.
   Em Unix, `SIGINT` interrompe uma resposta pendente, retorna código 130
   e impede o envio da mensagem seguinte. A conversa salva pode ser reaberta.
5. Uma chamada com `--model` e `-p` passa pela entrada Go e chega ao modelo
   alternativo da CLI TypeScript.

Para verificar só a camada TypeScript compilada, rode `node scripts/ciel-smoke.mjs`.
Para testar o lançador direto do código-fonte em um perfil temporário:

```sh
./test.sh ./scripts/ciel-dev.sh --offline --no-extensions --version
```

### Concorrência e falhas

Os [testes RPC](internal/rpc/client_test.go) usam subprocessos controlados
para inverter respostas, antecipar `agent_settled`, simular novas tentativas,
interromper um registro JSONL e travar o processo. Um cancelamento confirmado
permite reutilizar o cliente. Sem confirmação, a conexão deve ser descartada.
O [contrato de estado](testdata/rpc/state.jsonl) também verifica a omissão de
cabeçalhos privados.

Para reproduzir os casos críticos sem cache de testes:

```sh
go test -race -count=1 -timeout 30s -v ./internal/rpc \
  -run 'Test(CancelAndReuse|UnconfirmedAbortStopsSession|LostProcess|IndependentSessions)$'
```

O [servidor](internal/server/http_test.go) é testado com `httptest`. O
[teste do comando](cmd/ciel-server/main_test.go) abre uma porta temporária,
faz uma requisição local e solicita o encerramento pelo contexto Go.

### Leitura e executor Rust

O [teste de leitura](scripts/ciel-read-contract.mjs) compara a resposta completa
da ferramenta TypeScript com a mesma ferramenta recebendo bytes do daemon.
São sete casos: arquivo vazio, BOM inicial, BOM no limite de bytes, UTF-8
dividido entre blocos, intervalo de linhas com CRLF, UTF-8 inválido e arquivo
longo. O BOM é a marca de codificação que pode ocupar três bytes no início
do arquivo. Descartá-la antes da contagem muda a decisão de truncar a saída.

As suítes de `packages/env` verificam conformidade, operações diferenciais
com sequência reproduzível, processos e cancelamento remoto. A comparação
usa um adaptador de teste; a leitura normal da CLI ainda passa pelo Node.js.

## Cobertura e resultados

```sh
make coverage
go tool cover -func=coverage/go.out
go tool cover -html=coverage/go.out
```

`coverage/go.out` mede as instruções executadas pelos testes Go. Cada diretório
`coverage/cli.*` contém uma execução isolada do binário instrumentado pelo
teste de integração. As medições se sobrepõem e não devem ser somadas.

Referência local de **16/12/2026**, em Linux, após as fases 1 a 3:

| Verificação | Resultado |
| --- | ---: |
| Go com `-race` e integração da CLI | Aprovados |
| Testes Rust | 90/90 |
| Quatro suítes TypeScript do executor | 86/86 |
| Casos de leitura comparados | 7/7 |
| Cobertura dos testes Go, total | 63,2% |
| Cobertura de `internal/rpc` nos testes Go | 78,6% |
| Cobertura de `cmd/ciel` na integração | 73,7% |

Antes de substituir uma implementação, reproduza sucesso, falha e cancelamento
nas duas versões. Compare os eventos, os efeitos no disco, a sessão e as
chamadas ao modelo. Registre diferenças intencionais nos [contratos](contracts/README.md)
e casos pendentes no [roadmap](TODO.md).
