# Raiz enxuta, travas Git e Guardião de Documentação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** deixar na raiz só o necessário, remover sobras do Pi e impedir commit ou push com erro ou com documentação desatualizada.

**Architecture:** o `ciel_map` (`internal/projectmap`) passa a ler os links dos `.md` e a responder qual documento cobre cada arquivo de código. Um comando Go novo, `ciel-docguard`, usa essa resposta e as regras portadas do `editorial-manager`. Os hooks de `.husky/` e o CI chamam o mesmo comando.

**Tech Stack:** Go 1.27 (`internal/`, `cmd/`), Node 22 para os hooks, Git. Nenhuma dependência nova.

**Spec:** pedido do usuário de 21/12/2026 e as respostas dele, resumidos em Contexto.

## Contexto

Pedido: reduzir o ruído na raiz, mapear a dependência do Pi, travar commits e pushes com erro, exigir documentação atualizada, declarar o Ciel no `AGENTS.md` e criar um guardião em Go.

**O que a análise encontrou**

| Tema | Resultado |
| --- | --- |
| Dependência do Pi | Real e interna: `packages/*` é o código do Pi no repositório. Nada de `@earendil-works/*` vem do npm. |
| Pacotes indispensáveis | `pi-coding-agent`, `pi-agent-core`, `pi-ai`, `pi-tui`, `pi-schema`, `pi-telemetry`, `pi-mcp`, `pi-codemode`. `pi-env` não é importado pelo runtime, mas compila o daemon Rust usado por `ciel-map` e `ciel-executor`. |
| Pacotes a remover | Nenhum. As sobras são scripts e a pasta `.pi/`, que o Ciel não carrega (`configDir` é `.ciel`). |
| **Hook atual quebrado** | A versão local de `.husky/pre-commit` perdeu a aspa final: `sh -n` acusa erro na linha 27. Todo commit falha, mesmo com as verificações aprovadas. |
| Hook atual, segundo defeito | Ele refaz `git add` do arquivo inteiro e inclui trechos que você não tinha preparado. |
| HTML na raiz | 16 arquivos, todos ignorados pelo Git. 15 têm a sessão JSONL salva e podem ser refeitos. O `/digest` grava na raiz, por isso eles voltam. |
| Guardião de referência | Está em `~/Documentos/editorial-manager/scripts/doc_guard.py` e é **Python**. O plano porta as regras para Go. |
| Cobertura de docs | Simulação nos últimos 36 commits com código: 15 passariam. Nos outros, o guardião citaria o documento esquecido. |

**Decisões do usuário:** manter os pacotes e nomes do Pi; mover 4 Markdown da raiz; usar o mapa Go existente em vez de uma lista manual; aceitar exceção justificada no commit.

## Global Constraints

- Manter `@earendil-works/*`, o formato de manifesto `pi` e a ADR-001. Não renomear pacotes.
- Não adicionar o pacote npm `husky`: `.husky/` já funciona por `core.hooksPath`.
- O nome é "Guardião de Documentação" e o binário é `ciel-docguard`. "Guardian" já é o observador da sessão (`guardian.ts`).
- Exceção: linha `Docs-Impact: none - <motivo>`, com motivo de 10 caracteres ou mais.
- O guardião lê o **índice do Git**, não o disco, porque há várias sessões no mesmo checkout.
- Erro do Git ou do mapa bloqueia. A referência em Python trata a falha como texto vazio e deixa passar; aqui não.
- `AGENTS.md` continua em inglês; guias e mensagens da CLI, em português.
- Cada tarefa termina em um commit, só com arquivos dela. **Aprovar o plano autoriza esses commits, não o push.**

## Review Focus

1. `git add -p`: trechos não preparados nunca entram no commit (Tarefa 1).
2. Outra sessão com arquivo quebrado ou solto no disco: o guardião não bloqueia por isso (Tarefa 5).
3. Nomes com espaço ou acento: comparados corretamente, com `-z` (Tarefa 5).
4. Arquivo de código apagado ou renomeado: ainda exige o documento do diretório (Tarefa 6).
5. Push de branch nova, de ref apagada ou com commits anteriores ao guardião: não falha por engano (Tarefa 7).

## Pré-requisito

O checkout tem 21 arquivos modificados e 6 novos de outras sessões, entre eles `AGENTS.md`, `Makefile`, `README.md`, `package.json` e o próprio hook. Este plano altera os mesmos arquivos.

- [ ] Fazer a Tarefa 1 primeiro, para que commits voltem a funcionar.
- [ ] O usuário salva o trabalho pendente em commit ou autoriza que eu o faça. Sem isso, parar aqui.
- [ ] Criar a branch `chore/raiz-e-docguard` e copiar este plano para `plan/2026-12-21-raiz-e-docguard.md`.

---

### Task 1: Consertar o pre-commit

**Files:** Create `scripts/pre-commit.mjs`, `scripts/pre-commit.test.mjs`. Modify `.husky/pre-commit`.

**Interfaces:** Produces: `.husky/pre-commit` contém só `#!/bin/sh` e `exec node scripts/pre-commit.mjs`. A Tarefa 7 acrescenta o guardião ao script.

- [ ] **Teste que falha**, em repositório temporário como em `scripts/git-hooks.test.mjs`, com um `npm` falso no `PATH`:
  - `sh -n .husky/pre-commit` sai com 0;
  - `check` falha → o hook sai com 1;
  - arquivo todo preparado e formatado pelo `check` → a formatação entra no índice;
  - arquivo preparado em parte → o índice não muda; se o `check` alterou o arquivo, sai com 1 e cita o nome;
  - arquivo `a b ç.ts` → tratado como um só.
- [ ] Rodar `node --test scripts/pre-commit.test.mjs`. Esperado: FAIL.
- [ ] Implementar, nesta ordem: listar preparados (`git diff --cached --name-only --diff-filter=ACMR -z`) e parciais (interseção com `git diff --name-only -z`), rodar `check-lockfile-commit.mjs`, rodar `npm run check`, refazer `git add --` só dos não parciais.
- [ ] Rodar o teste. Esperado: PASS. Commit: `fix: repair the pre-commit hook and keep partial staging`.

### Task 2: Remover as sobras do Pi

**Files:**
- Delete em `scripts/`: `edit-tool-stats.mjs`, `read-tool-stats.mjs`, `session-context-stats.mjs`, `tool-stats.ts`, `stats.ts`, `cost.ts`, `repro-5893-wsl-bash.mjs`, `update-source-imports-to-ts.sh`.
- Delete: `packages/coding-agent/scripts/migrate-sessions.sh`, `packages/ai/scripts/generate-test-image.ts` (marcados "a confirmar" no seu `mapeamento-ciel.md`), `.pi/extensions/`, `.pi/git/`, `.pi/npm/`.
- Move: `.pi/prompts/*.md` → `.ciel/prompts/`. O Ciel passa a carregar `/is`, `/pr`, `/wr` e os demais.
- Modify: `.ciel/skills/github-work.md`, `.gitignore` (linhas `.pi/`), `docs/arquitetura/runtime-pi.md`.

Motivo: os oito scripts vêm do Pi, não têm chamadas e os de estatística leem `~/.pi/agent/sessions`. `ciel metrics` cobre o uso no Ciel. `ciel-dev.ps1` e `ciel-dev.bat` ficam: são seus.

- [ ] Reconfirmar cada arquivo com `project-map scan .` + `project-map impact <arquivo>` e com `git grep`. O mapa não vê chamadas feitas por `package.json` ou shell. Se surgir uso, manter o arquivo e registrar.
- [ ] Remover com `git rm`, mover com `git mv` e trocar `.pi/prompts/` por `.ciel/prompts/` na skill.
- [ ] Em `.ciel/prompts/`, trocar referências ao repositório do Pi por `altvoratech/ciel`, salvo as que tratam do upstream.
- [ ] Acrescentar a `runtime-pi.md` a tabela dos 9 pacotes: papel, quem usa e por que fica.
- [ ] Verificar: `npm run check` e `npm run test:scripts` passam; `git grep -n '\.pi/prompts'` só acha changelogs e `plan/`. Commit: `chore: drop unused Pi leftovers`.

### Task 3: Limpar a raiz

**Files:**
- Move: `TESTING.md` → `docs/testes.md`; `TODO.md` → `docs/roteiro.md`; `CONTRIBUTING.md` e `SECURITY.md` → `.github/`.
- Modify: os 27 arquivos que citam os quatro, entre eles `README.md`, `.github/ISSUE_TEMPLATE/*.yml`, `.github/workflows/checks.yml` (lista do lychee), `.gitignore` (`!/TODO.md`), `contracts/README.md` e `docs/**`. Changelogs de versões publicadas não mudam.
- Modify: `packages/coding-agent/src/core/session/ciel-digest.ts`, `ciel-plans.ts`, `docs/uso.md`, `scripts/ciel-smoke.mjs` se a verificação depender da pasta.
- Test: `packages/coding-agent/test/ciel-digest.test.ts`.

**Interfaces:** Produces: `getProjectDataDir(cwd?: string, agentDir?: string): string` em `ciel-plans.ts`, extraída de `getPlansDir`, que passa a usá-la.

- [ ] Mover com `git mv` e corrigir os links, inclusive os relativos dentro dos quatro arquivos.
- [ ] **Teste que falha:** `/digest` chama a CLI com `--dir` igual a `join(getProjectDataDir(cwd, agentDir), "exports")`, cria a pasta com modo `0700` e não grava nada em `cwd`.
- [ ] Implementar. O caminho continua aparecendo na resposta. `ciel digest --dir` e `/export` não mudam.
- [ ] Apagar da raiz os 14 `digest-*.html` e o `ciel-session-*.html`, conferindo antes que o JSONL de cada um ainda existe. **É irreversível: o Git não guarda esses arquivos.**
- [ ] Mover `session-3129540059.html` para `analise-sessions/`: não achei a sessão de origem.
- [ ] Remover `profiles-node/` se continuar vazia. Não tocar em `mapeamento-ciel.md`, `analise-sessions/`, `session-transcripts/` nem `project-map/`.
- [ ] Verificar: teste novo, `npm run check`, `make ciel-offline` e `CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs .artifacts/ciel`. Commit: `docs: move guides out of the root and save digests in the profile`.

Resultado: de 24 para 20 arquivos versionados na raiz, sem HTML. Os de configuração ficam porque npm, Go, TypeScript, Biome e Vitest são executados dali.

### Task 4: Ensinar o `ciel_map` a ligar documentos ao código

**Files:** Modify `internal/projectmap/{parse,index,graph,query}.go`, `packages/coding-agent/src/core/tools/ciel-map.ts`, `contracts/README.md`. Create `internal/projectmap/docs.go`, `docs_test.go`.

**Interfaces:** Produces:

```go
// Via: "file" (link direto), "directory" (mesmo diretório ou ancestral mais próximo) ou "none".
type DocCoverage struct { Via string; Docs []string }
func (i *Index) Docs(ctx context.Context, paths []string) (map[string]DocCoverage, error)
func MarkdownLinks(b []byte) []string // destinos locais, sem âncora, código ou URL externa
```

Nova ação `docs` com `path`; `inspect` ganha itens `documentedBy`.

- [ ] **Testes que falham:**
  - `docs/a.md` com `[g](../internal/x/gate.go)` → `gate.go` via `file`; `other.go` no mesmo diretório → via `directory`;
  - link para a pasta `internal/x` → cobre `internal/x/sub/y.go`;
  - arquivo apagado `internal/x/old.go` → via `directory`;
  - link em bloco de código ou externo → ignorado;
  - um documento que cita `m.ts` não retira `m.ts` de `orphans` nem entra em `impact`;
  - cache criado antes da mudança → `.md` reanalisado, sem criar alteração em `diff`.
- [ ] Rodar `go test ./internal/projectmap`. Esperado: FAIL.
- [ ] Implementar. Guardar os links em `facts.Docs` com um número `docParser = 1`, no mesmo padrão de `rustParser`. Guardar o vínculo em campo próprio, fora de `UsedBy`. Portar o regex de `doc_links.py`.
- [ ] Rodar `go test -race ./internal/projectmap ./cmd/ciel-map` e `npm run check`. Esperado: PASS. Commit: `feat: link documents to code in the project map`.

### Task 5: Regras do guardião

**Files:** Create `internal/docguard/{git,rules,secrets}.go`, os testes e `cmd/ciel-docguard/main.go`.

**Interfaces:** Consumes: `projectmap.MarkdownLinks`. Produces:

```go
type Finding struct { Rule, Path, Message string; Block bool }
type Git struct { Dir string }
func (g Git) Run(ctx context.Context, args ...string) ([]byte, error)
func Root(index []string) []Finding
func Links(index []string, read func(string) ([]byte, error)) ([]Finding, error)
func Secrets(diff []byte) []Finding // nomes e linhas acrescentadas de um diff unificado
```

`ciel-docguard pre-commit` executa as três. Saída 1 se houver um `Block`.

| Regra | Comportamento |
| --- | --- |
| Raiz | Bloqueia arquivo ou pasta versionada fora da lista: os 20 arquivos da Tarefa 3 e `.ciel .github .husky cmd contracts docs internal packages plan scripts testdata web`. `.md` ou `.html` soltos só no disco geram aviso. |
| Links | Bloqueia link local quebrado em `.md` da raiz, `docs/`, `contracts/`, `plan/`, `.github/` e `.ciel/`. Hoje há zero, então não precisa de lista de tolerância. `packages/` fica fora: tem 16 links antigos quebrados, vindos do Pi. |
| Segredos | Porta `secret_rules.py`: nomes sensíveis, chave privada, `AIza…` e `sk-…` bloqueiam; URL de banco com senha avisa. Só linhas acrescentadas. `gitleaks:allow` na linha libera, como no CI. Nunca imprime o valor. |

- [ ] **Testes que falham** com repositório temporário: um caso que passa e um que bloqueia por regra; arquivo solto só no disco → aviso e saída 0; link quebrado só no disco → saída 0; `docs/a b ç.md`; Git ausente → saída 1. Montar as chaves falsas por concatenação.
- [ ] Rodar `go test ./internal/docguard ./cmd/ciel-docguard`. Esperado: FAIL.
- [ ] Implementar, usando `git ls-files -z`, `git show :<path>` e `git diff --cached -U0`.
- [ ] Rodar os testes e `go run ./cmd/ciel-docguard pre-commit`. Esperado: PASS e saída 0. Commit: `feat: add the documentation guard`.

### Task 6: Documentação obrigatória

**Files:** Create `internal/docguard/coverage.go` e teste. Modify `cmd/ciel-docguard/main.go`.

**Interfaces:** Consumes: `(*projectmap.Index).Docs`, `DocCoverage`. Produces:

```go
func Coverage(changed []string, cover map[string]projectmap.DocCoverage, message string) []Finding
```

- **Código:** `cmd/`, `internal/`, `scripts/`, `.husky/`, `web/client/`, `packages/*/{src,prompts,daemon/src}/`, `Makefile`. Testes, `testdata/` e `.md` não contam, exceto os de `packages/*/prompts/`.
- **Documento válido:** `README.md`, `.github/SECURITY.md`, `contracts/`, `docs/` e `packages/*/{README.md,docs/}`. Não valem `plan/`, `docs/roteiro.md`, `docs/investigacoes/`, `docs/decisoes/` nem `docs/auditoria-documental.md`, que são histórico.
- **Regra:** agrupar os arquivos por diretório. Cada grupo coberto exige ao menos um dos documentos que o mapa indicou. Grupo sem cobertura exige `CHANGELOG.md` da raiz ou do pacote.
- **Mensagem de bloqueio:** diretório alterado, até 5 documentos candidatos e a linha `Docs-Impact` pronta para copiar.

- [ ] **Testes que falham:** `internal/policy/policy.go` sozinho → bloqueia e cita `docs/arquitetura/governanca.md`; com esse documento → passa; só com `CHANGELOG.md` → bloqueia; grupo sem cobertura com changelog → passa; `Docs-Impact: none - refatoração sem efeito externo` → passa; `Docs-Impact: none` ou motivo de 3 letras → bloqueia; a mesma linha em comentário `#` → não vale; só testes → passa; arquivo apagado → exige o documento.
- [ ] Implementar `ciel-docguard commit-msg <arquivo>`. Abrir o mapa com inventário de `git ls-files` (só arquivos presentes no disco, geração 0) e perfil próprio em `.artifacts/docguard`. Assim não precisa do daemon e não altera o histórico do `ciel_map`. Pular durante merge (`MERGE_HEAD`).
- [ ] Rodar `go test -race ./internal/docguard ./cmd/ciel-docguard`. Esperado: PASS. Commit: `feat: require the mapped document with each code change`.

### Task 7: Ligar hooks e CI

**Files:** Create `.husky/commit-msg`, `.husky/pre-push`. Modify `scripts/pre-commit.mjs`, `scripts/pre-commit.test.mjs`, `cmd/ciel-docguard/main.go` e teste, `.github/workflows/checks.yml`, `Makefile` (alvo `docs-guard`).

| Momento | O que roda |
| --- | --- |
| `pre-commit` | lockfile, `ciel-docguard pre-commit`, `npm run check` |
| `commit-msg` | `ciel-docguard commit-msg "$1"` |
| `pre-push` | `ciel-docguard pre-push` (refs pelo stdin), depois `make check build-executor test-go` e `npm run test:scripts` |
| CI (`checks.yml`) | `ciel-docguard range BASE..HEAD`, com `fetch-depth: 0` |

Os hooks usam `go run ./cmd/ciel-docguard`, para nunca rodar um binário velho. O CI repete a regra porque `--no-verify` ignora hooks locais. `./test.sh` continua no CI, por ser a suíte longa.

- [ ] **Testes que falham** para `pre-push` e `range`: intervalo normal; branch nova (SHA remoto zerado → `--not --remotes`); ref apagada → nada a verificar; commit sem `cmd/ciel-docguard/main.go` na árvore → regra de documentação não se aplica; segredo incluído e removido em commits do mesmo push → bloqueia.
- [ ] Implementar. No `pre-push`, limpar as variáveis de `git rev-parse --local-env-vars` antes dos testes: o Git exporta `GIT_DIR`, e testes que criam repositórios usariam o seu.
- [ ] Verificar em clone temporário, com remoto local: commit sem documento falha, com documento passa, com `Docs-Impact` passa; push com teste Go quebrado falha. Commit: `feat: enforce checks and documentation in Git hooks and CI`.

### Task 8: Refazer o `AGENTS.md` e fechar a documentação

**Files:** Modify `AGENTS.md`, `README.md`, `.github/CONTRIBUTING.md`, `docs/ciel.md`, `docs/testes.md`, `docs/roteiro.md`, `docs/arquitetura/README.md`, `docs/decisoes/README.md`, `CHANGELOG.md`. Create `docs/decisoes/009-guardiao-de-documentacao.md`.

Estrutura nova do `AGENTS.md`:

1. **Ciel** — o que é, escopo (CLI pessoal no Linux, sem distribuição), papéis de TypeScript, Go e Rust.
2. **Find code first** — consultar `ciel_map` antes de buscar texto: `files`/`symbols` para localizar, `impact` antes de alterar ou remover, `docs` para saber o que atualizar. Fora do Ciel, usar `project-map scan .` e as mesmas consultas. `grep` complementa para chamadas em shell e `package.json`.
3. **Protocols** — uma linha e um link para sessão JSONL, RPC, executor, mapa e aprovações (`contracts/README.md`, `docs/arquitetura/protocolos.md`).
4. **Policies** — aprovações, segredos, perfis temporários, documentação obrigatória e `Docs-Impact`.
5. **Code, commands, dependencies, Git, issues** — regras atuais, sem perda. Os dois parágrafos longos sobre workers do Vitest vão para `docs/testes.md`, com link.
6. **Pi sync** — única seção sobre o Pi: `upstream` só para leitura, nomes preservados, cherry-pick conforme `docs/ciel.md#sincronizar-com-o-pi`.

- [ ] Reescrever. Aplicar os itens 1 a 4 da auditoria anterior (changelog da raiz, links do fork, recompilar Go, `~/.ciel/agent/bin`).
- [ ] **Não mudar** a seção "User Override", a lista "Never run" nem "Always ask before removing": são travas suas, e os itens 5 a 7 da auditoria não foram aprovados.
- [ ] Comparar regra a regra com a versão anterior e listar no commit o que mudou de lugar ou saiu.
- [ ] Escrever a ADR-009: usar o mapa, ler o índice do Git e permitir exceção justificada.
- [ ] Commit: `docs: declare Ciel, its protocols and policies in AGENTS.md`.
- [ ] Salvar na memória do projeto a sua orientação: consultar `ciel_map` ou `project-map` antes de buscar ou propor mapas manuais.

---

## Verificação final

- [ ] `make check`, `make test-go`, `npm run test:scripts` e os testes TypeScript alterados.
- [ ] `make ciel-offline` e `CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs .artifacts/ciel`.
- [ ] `PATH="$PATH:$HOME/.ciel/agent/bin" ./test.sh`.
- [ ] `git ls-files | grep -v /` lista 20 arquivos, e `ls *.html` não encontra nada.
- [ ] Em perfil temporário: `/digest` grava no perfil e `/is` aparece entre os comandos.
- [ ] `go run ./cmd/ciel-docguard range <base>..HEAD` passa nos commits deste plano.

**Limites conhecidos:** os hooks verificam a árvore de trabalho no `npm run check` e nos testes, então o trabalho de outra sessão ainda pode interferir ali; o CI verifica o commit isolado. O guardião confirma que o documento certo mudou, não que o texto está correto.

**Execução recomendada:** Native (superpowers:executing-plans), com uma revisão no fim. As Tarefas 4 a 7 dependem das mesmas interfaces, e você pediu para economizar cota com subagentes.
