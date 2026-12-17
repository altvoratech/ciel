# pi-env local

O Ciel usa o [daemon Rust](daemon/) do Pi por entrada e saída padrão.
O [executor Go](../../internal/executor/client.go) controla a conexão e o
[mapa](../../cmd/ciel-map/main.go) inicia sua própria instância. A CLI não
importa um cliente TypeScript de Env. `src/connection.ts` e `src/process.ts`
são referências independentes para os testes do protocolo.

Na raiz do checkout, `make ciel` prepara a CLI inteira. Depois de mudar o
daemon, use `make build-executor` e `make test-contract`. O script de build
reutiliza um binário das mesmas fontes em `daemon/target/debug/pi-env`.
`daemon/build.rs` lê a versão do manifesto privado para responder a `hello`.
`PI_ENV_DAEMON` permite apontar os testes de protocolo a outro binário.

- [Protocolo binário](docs/protocol.md), incluindo `readText` do Ciel.
- [Contratos locais e cobertura](../../contracts/README.md#executor-privado).
- [Avisos de terceiros](THIRD_PARTY_NOTICES.md).
