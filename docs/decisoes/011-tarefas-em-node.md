# ADR-011 — Um executor de tarefas em Node

**Estado:** Adotada em 23/12/2026. Substitui o `Makefile`.

## Problema e alternativa

O projeto tinha dois executores com nomes iguais e efeitos diferentes. `make build` compilava Go e o visualizador Bash; `npm run build` compilava só o TypeScript. `make check` incluía Go; `npm run check`, não. O `Makefile` também dependia de `awk`, `sed`, `install` e `mktemp`.

Alternativas descartadas:

- `just` e `Taskfile`: mais uma ferramenta para instalar e fixar.
- Tarefas do `mise`: ele é opcional no projeto.
- Bazel: exige descrever cada pacote em arquivos próprios. `go` e `cargo` já recompilam só o que mudou.

## Escolha e consequência

Cada tarefa é um script npm. `scripts/tasks.mjs` guarda a ordem, os pré-requisitos e os comandos. O Node já era obrigatório, e `scripts/check.mjs` já seguia esse padrão.

- **Um nome, um efeito.** `npm run build` prepara a CLI inteira. `build:ts` e `build:native` são as partes.
- **Versões exatas.** Todo comando recebe `GOTOOLCHAIN` e `RUSTUP_TOOLCHAIN`, lidos dos [arquivos fixados](010-versoes-fixadas.md).
- **Pré-requisito uma vez só.** `node scripts/tasks.mjs test:contract test:integration` compila os binários uma vez.
- **Um conjunto a menos.** `make test` não tem substituto: `npm run verify` já incluía tudo o que ele rodava. `npm test` continua sendo a suíte dos pacotes.

**Evidência:** [Tarefas](../../scripts/tasks.mjs), [testes](../../scripts/tasks.test.mjs).

## Verificação e limite

Os testes conferem a correspondência com o `package.json`, a ordem, a parada na primeira falha e as versões passadas ao `go`. O executor não usa shell, exceto para o `npm` no Windows, mas o Ciel continua sendo desenvolvido e testado só em Linux: `ciel-dev.sh`, os hooks e o `./test.sh` ainda exigem um shell POSIX.
