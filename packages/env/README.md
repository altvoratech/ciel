# pi-env local

O Ciel usa o [daemon Rust](../../rust/crates/env/) do Pi por entrada e saída padrão.
O [executor Go](../../go/internal/executor/client.go) controla a conexão e o
[mapa](../../go/cmd/ciel-map/main.go) inicia sua própria instância. A CLI não
importa um cliente TypeScript de Env. `src/connection.ts` e `src/process.ts`
são referências independentes para os testes do protocolo.

Na raiz do checkout, `npm run build` prepara a CLI inteira. Depois de mudar o
daemon, use `npm run build:native` e `npm run test:contract`. O script de build
reutiliza um binário release das mesmas fontes em `bin/pi-env`.
`rust/crates/env/build.rs` lê a versão do manifesto privado para responder a `hello`.
`PI_ENV_DAEMON` permite apontar os testes de protocolo a outro binário.

- [Protocolo binário](docs/protocol.md), incluindo `readText` do Ciel.
- [Contratos locais e cobertura](../../contracts/README.md#executor-privado).
- [Avisos de terceiros](THIRD_PARTY_NOTICES.md).
