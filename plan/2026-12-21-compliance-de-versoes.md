# Compliance de versões e bloqueio de compilação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** impedir compilação com Go, Rust, Node, npm ou dependências fora da versão fixada, e impedir que o CI compile a entrega antes de testes e análise estática passarem.

**Architecture:** cada ferramenta mantém a versão no arquivo que ela já lê. Um script Node compara esses arquivos com a máquina e `make build` depende dele. O `mise` instala as mesmas versões com checksum. No CI, a compilação final depende de todas as verificações, e um único job, `gate`, decide o resultado.

**Tech Stack:** GNU Make, Node (`node:test`, sem dependência nova), mise, staticcheck, Clippy, Biome, GitHub Actions.

**Spec:** pedido do usuário de 21/12/2026: travas rígidas contra compiladores e dependências desatualizados; CI que bloqueia a compilação sem testes unitários, de integração e análise estática; gerenciador de versões, lockfiles e scripts de ambiente, para Go, Rust e Bun/Node.js.

## Contexto

O plano é aplicado no Ciel, que já usa Go, Rust e Node. Para levar a outro projeto, copie `scripts/toolchain.mjs`, `mise.toml` e os workflows. O Ciel não usa Bun para compilar; a trava de Bun só vale quando `mise.toml` declara `bun`.

**O que existe e o que falta (medido em 21/12/2026)**

| Tema | Hoje | Furo |
| --- | --- | --- |
| Go | `go 1.27.5` em `go.mod` | Um Go mais novo é aceito. |
| Rust | `1.100.1` em `packages/env/daemon/rust-toolchain.toml` | Só vale naquela pasta. `cmd/ciel-bash-view` compila com o Rust padrão da máquina. |
| Node | `engines >=22.19.0` | Sem trava: 24.22.0 aqui, 24.24.0 no `ci.yml`, 22 no `npm-audit.yml`. |
| Lockfiles | `npm ci`, `cargo --locked`, `go.sum`, versões exatas | `make build` aceita um `node_modules` antigo depois de um `git pull`. |
| Análise estática | `go vet`, `gofmt`, Biome, `tsc`, CodeQL | Clippy não roda em lugar nenhum. O `npm run check` corrige a formatação no CI em vez de reprovar. |
| Vulnerabilidades | `govulncheck` e `cargo-audit` no PR | `npm audit` só roda por agenda e já falha na `main`. |
| Bloqueio no GitHub | Nenhum ruleset | Dá para fazer merge ou push na `main` com o CI vermelho. |

Clippy com `-D warnings`, `go mod tidy -diff`, `go mod verify` e Biome já passam. `cargo fmt --check` passa no `ciel-bash-view` e falha no daemon.

**Decisões**

| Escolha | Motivo |
| --- | --- |
| **mise**, não asdf | Tem `mise.lock` com checksum e `mise install --locked`. No asdf, cada plugin decide se confere o download. |
| mise é o instalador, não a trava | `nvm`, `rustup` e o Go atual continuam servindo se a versão for a mesma. |
| Versão exata, não mínima | "Mais novo" também produz um binário diferente do testado. |
| Compilação sem rede; revisão das versões com prazo de 30 dias | Um lançamento novo não quebra o build no meio do dia. O prazo vencido bloqueia push e CI, mas não uma compilação local nem um `git bisect`. |
| Dependência "desatualizada" = diferente do lockfile ou com vulnerabilidade conhecida | Exigir sempre a última versão contraria `min-release-age` e quebraria a sincronização com o Pi. |
| "Compilação bloqueada" = job `build` do CI | Testes de integração precisam de binários. Esses são de teste; a entrega só compila depois. |
| Sem variável para pular a trava | O pedido é trava rígida. Para mudar a versão, muda-se o arquivo fixado. |

## Global Constraints

- Versões: Go `1.27.5`, Rust `1.100.1`, Node `24.24.0`, npm `11.21.3` (o que acompanha esse Node).
- `engines >=22.19.0` não muda: é o mínimo para **usar** o Ciel. A trava vale para **compilar**.
- A web está pausada: fora do `gate`. `web/`, `make test-web` e `internal/server` não mudam.
- Não mover `packages/env/daemon/rust-toolchain.toml` nem formatar o daemon: vêm do Pi e gerariam conflito a cada sincronização.
- Actions fixadas por SHA; binários baixados no CI conferidos com `sha256sum -c`, como em `checks.yml`.
- Dependência nova só com versão exata. Lockfile só com `PI_ALLOW_LOCKFILE_CHANGE=1` e autorização do usuário.
- Cada tarefa atualiza `docs/testes.md` e `CHANGELOG.md` no mesmo commit. **Aprovar o plano autoriza os commits, não o push nem a Tarefa 7.**

## Review Focus

1. Job pulado no CI: o GitHub trata "skipped" como aprovado em uma verificação obrigatória. O `gate` precisa reprovar (Tarefa 6).
2. Versão mais nova, `-nightly` ou `rc`: bloqueia como a antiga (Tarefa 2).
3. `git pull` que muda o lockfile: bloqueia e mostra `npm ci --ignore-scripts`; pacotes opcionais de outra plataforma não geram alarme (Tarefa 2).
4. Sem rede: compilar e testar continuam funcionando; a revisão falha sem renovar o prazo (Tarefas 2 e 5).
5. Data de revisão inválida ou no futuro: bloqueia (Tarefa 5).

## Pré-requisitos

- [ ] Fazer o commit do Dev Mode no `verify-cli`, ainda pendente: mexe no mesmo `Makefile`.
- [ ] A Tarefa 1 entra no PR #1. As demais, em uma branch nova, `chore/compliance-de-versoes`, criada a partir dele.
- [ ] O usuário instala Node 24.24.0 (`nvm install 24.24.0`). Sem isso, a trava bloqueia o próprio checkout a partir da Tarefa 2.

---

### Task 1: Tirar a web pausada do CI

**Files:** Modify `.github/workflows/ci.yml`, `docs/testes.md`, `CHANGELOG.md`.

- [ ] Remover do `ci.yml` só os passos `npm --prefix web ci --ignore-scripts` e `make test-web`.
- [ ] Registrar em `docs/testes.md`, junto de `make test-web`: a web está pausada e fora do CI; o teste falha porque `/history` espera o fim do turno enquanto há aprovação pendente (`c.op.Lock()` em `internal/server/web.go`) e estoura 20 s.
- [ ] Commit: `fix: take the paused web client out of CI`. Depois do push autorizado, o job `linux` deve ficar verde: todas as outras etapas já passaram em `e87538097c`.

### Task 2: Trava de ambiente

**Files:** Create `scripts/toolchain.mjs`, `scripts/toolchain.test.mjs`, `docs/decisoes/010-versoes-fixadas.md`. Modify `package.json`, `Makefile`, `docs/decisoes/README.md`, `docs/testes.md`, `README.md`, `AGENTS.md`, `CHANGELOG.md`.

**Interfaces:** Produces:

```js
/** Lê go.mod, rust-toolchain.toml, package.json e mise.toml (se existir). bun só aparece se o mise.toml o declarar. */
export function pins(root) // → { go, rust, node, npm, bun? }, versões sem prefixo; lança erro se mise.toml divergir
export function mismatches(pins, found) // → [{ tool, expected, found, fix }]
export function staleModules(lock, installed) // → ["node_modules/x: 1.0.0, esperado 1.1.0"]
```

`node scripts/toolchain.mjs` imprime uma linha por problema em stderr e sai com 1. Sem problema, não imprime nada.

- [ ] **Teste que falha** (`node --test scripts/toolchain.test.mjs`), com pastas temporárias:

```js
const want = { go: "1.27.5", rust: "1.100.1", node: "24.24.0", npm: "11.21.3" };
assert.deepEqual(mismatches(want, want), []);
for (const go of ["1.27.4", "1.28.0", "1.27.5-rc1", undefined]) assert.equal(mismatches(want, { ...want, go })[0].tool, "go");
assert.equal(mismatches(want, { ...want, rust: "1.100.1-nightly" }).length, 1);
assert.match(mismatches(want, { ...want, node: "24.22.0" })[0].fix, /nvm install 24\.24\.0|mise install/);

const lock = { "": {}, "packages/a": {}, "node_modules/a": { link: true }, "node_modules/x": { version: "1.1.0" }, "node_modules/win": { version: "1.0.0", optional: true } };
assert.deepEqual(staleModules(lock, { "node_modules/x": { version: "1.1.0" } }), []);
assert.equal(staleModules(lock, { "node_modules/x": { version: "1.0.0" } }).length, 1);
assert.equal(staleModules(lock, {}).length, 1);
```

  Outros casos: `pins` com `mise.toml` divergente de `go.mod` lança erro que cita os dois arquivos; `bun` declarado sem `bun.lock` lança erro; `node_modules` ausente produz uma só linha com `npm ci --ignore-scripts`; a CLI com um `go` falso no `PATH` sai com 1 e com `PATH` sem `rustc` cita `rust`, sem stack trace.
- [ ] Acrescentar ao `package.json` da raiz, sem mudar `engines`:

```json
"devEngines": {
	"runtime": { "name": "node", "version": "24.24.0", "onFail": "error" },
	"packageManager": { "name": "npm", "version": "11.21.3", "onFail": "error" }
}
```

  Conferir em pasta temporária se `npm run` e `npm ci` recusam outra versão. Se algum aceitar, a trava continua sendo o script; registrar isso na ADR.
- [ ] Implementar. Versões encontradas: `go env GOVERSION` (só o primeiro campo, sem `go`), `rustc --version` (segundo campo), `process.versions.node`, `npm --version`, `bun --version`. `staleModules` recebe o campo `packages` de `package-lock.json` e de `node_modules/.package-lock.json`, e ignora entradas `link`, `optional`, `devOptional` e as que não contêm `node_modules/`.
- [ ] No `Makefile`, forçar a versão fixada em qualquer pasta e exigir a verificação:

```make
export GOTOOLCHAIN := go$(shell awk '/^go /{print $$2}' go.mod)
export RUSTUP_TOOLCHAIN := $(shell sed -n 's/^channel = "\(.*\)"/\1/p' packages/env/daemon/rust-toolchain.toml)

toolchain:
	node scripts/toolchain.mjs
```

  `build`, `check`, `test-go`, `test-race` e `test-rust` passam a depender de `toolchain`. `ciel-dev.sh`, os hooks e as demais suítes já passam por `make`.
- [ ] Verificar: `make build` com Node 24.22.0 sai com 2 e mostra o comando de correção; com 24.24.0 passa; `time make toolchain` abaixo de 0,5 s; `make test-dev` passa.
- [ ] Escrever a ADR-010 com a tabela **Decisões** e o limite: `cargo` ou `go` chamados fora do `make` não passam pela trava. Atualizar as versões em `docs/testes.md` (linha 10) e no `README.md`.
- [ ] Commit: `feat: block builds on toolchain and module drift`.

### Task 3: mise e lockfiles

**Files:** Create `mise.toml`, `mise.lock`. Modify `internal/docguard/rules.go` e seu teste, `.npmrc`, `docs/testes.md`, `CHANGELOG.md`.

**Interfaces:** Consumes: `pins(root)` já valida `mise.toml`.

- [ ] **Teste que falha:** em `internal/docguard`, `Root([]string{"mise.toml", "mise.lock"})` não devolve achados. Implementar em `rootFiles`.
- [ ] Criar `mise.toml`. `lock --check` existe desde a 2026.11.10:

```toml
min_version = "2026.11.10"

[settings]
lockfile = true
locked = true

[tools]
node = "24.24.0"
go = "1.27.5"
rust = "1.100.1"
```

- [ ] Com o mise instalado pelo usuário, rodar `mise lock` para `linux-x64` e depois `mise lock --check`. Esperado: saída 0. Se só `rust` for recusado por falta de checksum, tirá-lo do `mise.toml`: o rustup já confere os próprios downloads. Registrar na ADR.
- [ ] Verificar em `MISE_DATA_DIR` temporário: `mise install --locked && mise exec -- make toolchain` passa.
- [ ] Acrescentar `engine-strict=true` ao `.npmrc` e rodar `npm ci --ignore-scripts`. Se um pacote recusar Node 24.24.0, parar e mostrar qual é.
- [ ] Documentar os lockfiles em `docs/testes.md`:

| Linguagem | Lockfile | Trava |
| --- | --- | --- |
| Ferramentas | `mise.lock` | `mise install --locked` |
| Go | `go.sum` | `go mod verify`, `go mod tidy -diff` |
| Rust | os dois `Cargo.lock` | `--locked` em todo `cargo` |
| Node | `package-lock.json`, `install-lock/` | `npm ci --ignore-scripts`, `staleModules` |
| Bun, em outros projetos | `bun.lock` | `bun install --frozen-lockfile` |

- [ ] Commit: `feat: install the pinned toolchain with mise`.

### Task 4: Análise estática rigorosa

**Files:** Modify `Makefile`, `go.mod`, `go.sum`, `docs/testes.md`, `CHANGELOG.md` e os arquivos Go com achados.

- [ ] Fixar o staticcheck no próprio `go.mod`: `go get -tool honnef.co/go/tools/cmd/staticcheck@2026.2.2`. O `go.sum` guarda o checksum.
- [ ] Medir com `go tool staticcheck ./...`. Corrigir os achados. Se forem mais de 30, parar e mostrar a contagem por regra antes de editar. Não usar `//lint:ignore` sem motivo na mesma linha.
- [ ] Criar o alvo e trocar `check` por `lint` em `verify-cli`:

```make
lint: check
	go tool staticcheck ./...
	go mod verify
	go mod tidy -diff
	cargo clippy $(BASH_VIEW) --all-targets -- -D warnings
	cargo fmt --check --manifest-path cmd/ciel-bash-view/Cargo.toml
	cd packages/env/daemon && cargo clippy --locked --all-targets -- -D warnings
```

- [ ] Provar cada trava com uma mudança temporária, desfeita em seguida: variável Rust sem uso, `fmt.Sprintf` com argumento errado em Go e dependência sem uso em `go.mod`. Esperado: `make lint` falha nas três.
- [ ] Rodar `make lint`. Esperado: 0. Commit: `feat: add strict static analysis for Go and Rust`.

### Task 5: Prazo de revisão e vulnerabilidades

**Files:** Create `scripts/toolchain-review.json`. Modify `scripts/toolchain.mjs` e teste, `scripts/npm-audit.mjs`, `Makefile`, `.husky/pre-push`, `docs/testes.md`, `CHANGELOG.md`.

**Interfaces:** Produces:

```js
export const REVIEW_DAYS = 30;
export function reviewProblem(reviewed, today) // datas "AAAA-MM-DD" → string | undefined
export async function outdated(pins, fetchText) // → [{ tool, pinned, latest }]
```

`toolchain-review.json` contém só `{ "reviewed": "2026-12-21" }`. `make toolchain-fresh` roda `toolchain.mjs --fresh` (sem rede). `make toolchain-review` roda `--review`: consulta as fontes e só grava a data de hoje se nada estiver atrasado.

| Ferramenta | Fonte | Atrasada quando |
| --- | --- | --- |
| Go | `https://go.dev/dl/?mode=json` | há correção na mesma linha (`1.27.x`) ou a linha saiu da lista |
| Node e npm | `https://nodejs.org/dist/index.json` | há versão nova na mesma linha (`24.x`), a linha não é LTS ou o npm fixado não é o dessa versão |
| Rust | `https://static.rust-lang.org/dist/channel-rust-stable.toml` | difere da estável: o Rust só corrige a última |

- [ ] **Teste que falha:** `reviewProblem("2026-12-21", "2027-01-20")` é `undefined`; com `"2027-01-21"` devolve texto que cita `make toolchain-review`; `"2027-02-01"` revisada no futuro, `"ontem"` e `undefined` devolvem texto. Com `fetchText` falso: Go `1.27.6` disponível → atrasado; só `1.28.0` e `1.27.5` → em dia; Node `24.25.0` → atrasado; Rust `1.101.0` → atrasado; erro de rede → `--review` sai com 1 e o arquivo fica idêntico.
- [ ] Implementar e acrescentar `toolchain-fresh` à linha `make` do `.husky/pre-push`.
- [ ] Rodar `node scripts/npm-audit.mjs` e mostrar a lista ao usuário. Para cada item: atualizar para a versão corrigida, com autorização para o lockfile, ou aceitar em `acceptedAdvisories` com `package`, `reason` e um campo novo, `expires`. Uma exceção vencida volta a bloquear; testar isso com um `npm` falso no `PATH`.
- [ ] Commit: `feat: expire toolchain pins and accepted advisories`.

### Task 6: CI que bloqueia a compilação

**Files:** Create `.github/actions/setup/action.yml`. Modify `.github/workflows/{ci,checks,npm-audit}.yml`, `docs/testes.md`, `CHANGELOG.md`.

```
prepare ─┬─ static ──────┐
         ├─ unit ────────┤
         ├─ integration ─┼─► build ─► gate (única verificação obrigatória)
security ┴─ audit ───────┘
```

| Job | Conteúdo |
| --- | --- |
| `prepare` | Instala o mise fixado, com `sha256sum -c`; roda `mise lock --check`, `mise install --locked`, `mise exec -- make toolchain toolchain-fresh`. Baixa o catálogo com `npm run hydrate:model-data` e publica `packages/ai/src/providers/data/` como artefato. |
| `static` | `make ciel-offline`, `make lint` e `git diff --exit-code`, que reprova a formatação que o Biome corrigiu. |
| `unit` | `make ciel-offline`, `make test-race test-rust`, `./test.sh` |
| `integration` | `make ciel-offline`, `node scripts/ciel-readers.mjs`, remoção do filtro LFS, `make test-contract test-integration test-dev`, `npm run test:mcp-conformance` |
| `security`, `audit` | `checks.yml` e `npm-audit.yml`, chamados com `uses:` |
| `build` | `needs` com os seis anteriores. `make ciel-offline`, `.artifacts/ciel --version` e os `sha256sum` no resumo. Não publica nada. |
| `gate` | `needs` com os sete, `if: always()` |

- [ ] Criar a action composta `setup`. Ela lê as versões dos arquivos fixados, sem repeti-las no YAML: `node -p "require('./package.json').devEngines.runtime.version"` alimenta `actions/setup-node`; `go-version-file: go.mod`; `rustup toolchain install` em `packages/env/daemon`. Inclui `fd`, `rg`, `npm ci --ignore-scripts` e, com a entrada `catalog: true`, baixa o artefato. Usar os SHAs já presentes no `ci.yml`.
- [ ] Reescrever `ci.yml` com os jobs acima. Todos usam o mesmo catálogo, então o `build` compila o que foi testado. `timeout-minutes`: 30.
- [ ] Em `checks.yml`, trocar `push` e `pull_request` por `workflow_call`, mantendo `schedule` e `workflow_dispatch`. Em `npm-audit.yml`, acrescentar `workflow_call` e trocar o Node 22 pela action `setup`. Na execução agendada de `checks.yml`, acrescentar um job com `make toolchain-review` para avisar antes do prazo; ele não grava nada no repositório.
- [ ] Escrever o `gate`, que reprova `failure`, `cancelled` e `skipped`:

```yaml
gate:
  if: always()
  needs: [prepare, static, unit, integration, security, audit, build]
  runs-on: ubuntu-latest
  steps:
    - env:
        NEEDS: ${{ toJSON(needs) }}
      run: jq -e 'to_entries | map(select(.value.result != "success") | .key) | if length == 0 then true else error("bloqueado por: " + join(", ")) end' <<<"$NEEDS"
```

- [ ] Testar a expressão `jq` localmente com três entradas: tudo `success` → 0; um `failure` → diferente de 0; um `skipped` → diferente de 0.
- [ ] Conferir se cada comando do `linux` antigo aparece em um job novo. Commit: `feat: gate the build on tests and static analysis`.
- [ ] Após push autorizado, provar em uma branch descartável, com um teste Go quebrado: `unit` falha, `build` aparece como `skipped` e `gate` falha. Apagar a branch com autorização.

### Task 7: Tornar o bloqueio obrigatório no GitHub

Muda a configuração do repositório. **Pedir autorização própria**, depois do primeiro `gate` verde.

- [ ] Criar um ruleset ativo para `main`, sem exceções, que bloqueia force push e exclusão e exige `gate`, os quatro `analyze (…)` do CodeQL e `review`.
- [ ] Explicar antes o efeito: push direto na `main` deixa de funcionar; toda mudança passa por PR. O dono ainda pode desligar a regra nas configurações.
- [ ] Verificar: `gh api repos/altvoratech/ciel/rulesets` lista a regra, e o merge do PR de teste da Tarefa 6 aparece bloqueado.
- [ ] Documentar em `docs/testes.md`. Commit: `docs: describe the required checks`.

---

## Verificação final

- [ ] `make verify-cli`, `./test.sh`, `npm run test:scripts` e `make ciel-offline`.
- [ ] Trocar cada versão fixada por outra, uma por vez: `make build` falha em Go, Rust, Node e npm.
- [ ] Sem rede: `make build` e `make test-dev` passam.
- [ ] `make docs-guard ARGS="range origin/main..HEAD"` passa.

**Limites conhecidos:** a trava local pode ser contornada por quem edita o `Makefile`; a garantia é o `gate` com o ruleset. O `ci.yml` passa de 1 job para 8 e soma mais minutos de máquina, porque cada job prepara o próprio ambiente. Os achados do staticcheck e a lista atual do `npm audit` ainda não foram medidos: as Tarefas 4 e 5 começam por eles.

**Execução recomendada:** Native (superpowers:executing-plans), com uma revisão no fim. As Tarefas 2 a 6 dependem do mesmo script e do mesmo `Makefile`.
