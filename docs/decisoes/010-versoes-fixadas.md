# ADR-010 — Compilar só com as versões fixadas

**Estado:** Adotada em 21/12/2026.

## Problema e alternativa

O mesmo commit era compilado com ferramentas diferentes. O Node era 24.22.0 na máquina de desenvolvimento, 24.24.0 em um workflow e 22 em outro. A versão fixada do Rust só valia na pasta do daemon, então o visualizador Bash usava o Rust padrão da máquina. E `make build` aceitava um `node_modules` anterior ao último `git pull`.

Alternativas descartadas:

- Versão mínima: uma ferramenta mais nova também gera um binário diferente do testado.
- Exigir um gerenciador de versões: `nvm`, `rustup` e uma instalação manual servem quando a versão é a mesma.
- Consultar a última versão a cada compilação: exige rede, e um lançamento quebraria o build no meio do dia.
- Uma variável para pular a verificação: deixaria de ser uma trava. Para mudar a versão, muda-se o arquivo fixado.

## Escolha e consequência

Cada versão fica no arquivo que a própria ferramenta lê: `go/go.mod`, `rust/rust-toolchain.toml` e `devEngines` em `package.json`. `npm run toolchain` compara esses arquivos com a máquina e os módulos npm instalados com o lockfile. `npm run build:native` e os testes dependem dele.

- **Go e Rust.** O [executor de tarefas](011-tarefas-em-node.md) define `GOTOOLCHAIN` e `RUSTUP_TOOLCHAIN` com a versão exata. Se ela faltar, o `go` e o `rustup` a baixam.
- **Node e npm.** Não se trocam sozinhos: a compilação para e mostra o comando de correção.
- **As versões vencem.** Uma versão exata também envelhece. A revisão vale 30 dias e bloqueia push e CI, mas não a compilação local nem um `git bisect`.
- **Uso e compilação são diferentes.** `engines` continua com o mínimo para usar o Ciel. `devEngines` vale para quem compila.
- **Pasta do Pi preservada.** `rust-toolchain.toml` não foi movido para a raiz, para não criar conflito nas sincronizações.

**Evidência:** [Verificação](../../scripts/toolchain.mjs), [tarefas](../../scripts/tasks.mjs).

## Verificação e limite

Os testes cobrem versão antiga, nova, de pré-lançamento e ausente, e módulos fora do lockfile. Veja o [guia](../testes.md#versões-fixadas). `go` ou `cargo` chamados fora do `make` não passam pela trava. O `devEngines` do npm é uma camada extra, sem teste próprio. Ainda não há `mise.lock`, então o `mise` instala as versões exatas sem conferi-las com um checksum versionado.
