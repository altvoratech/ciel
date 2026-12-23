# Mapeamento Ciel

Este documento reúne as análises dos diretórios do Ciel na ordem indicada pelo usuário.

## Scripts

Status: `[em uso]` indica que foi identificado um ponto de entrada ou consumidor no checkout; não confirma uma execução recente. `[sem uso/delete a confirmar]` indica que nenhum consumidor foi encontrado e que a remoção ainda precisa ser confirmada.

Marcações cumulativas: `[build]` para uso no fluxo de compilação, `[ci]` para execução no CI, `[testes]` para chamada ou importação por testes e `[manual]` para execução sob demanda.

- `packages/coding-agent/scripts/generate-references.ts` [manual] [testes] — Regenera a documentação de configuração de modelos via `npm run generate:references`; os testes importam o gerador para conferir o arquivo versionado (`packages/coding-agent/package.json:40`, `packages/coding-agent/test/references.test.ts:3-13`).
- `packages/coding-agent/scripts/generate-schemas.ts` [manual] [testes] — Regenera os esquemas JSON de configuração via `npm run generate:schemas`; os testes importam o gerador para conferir os arquivos versionados (`packages/coding-agent/package.json:39`, `packages/coding-agent/test/config-schemas.test.ts:36-47`).
- `packages/coding-agent/scripts/migrate-sessions.sh` [sem uso/delete a confirmar] — O Project Map não detectou consumidores, e a busca no checkout não encontrou chamadas. O Ciel já executa a migração equivalente na inicialização (`packages/coding-agent/src/main.ts:724`, `packages/coding-agent/src/migrations.ts:305-310`).
- `packages/env/scripts/build-daemon.mjs` [build] [ci] [testes] — Compila o daemon Rust. `make ciel` (usado no CI) e `make ciel-offline` chegam ao script via `build-executor` e `npm run build:daemon`; o setup do Vitest de `env` o chama quando `PI_ENV_DAEMON` não está definido (`Makefile:10-14,41-42`, `packages/env/package.json:8`, `.github/workflows/ci.yml:39`, `packages/env/test/build-daemon.ts:9-12`).
- `packages/tui/native/darwin/build.sh` [em uso] [manual] — Regenera `darwin-platform.node` em `prebuilds/` via `build:native:darwin`; o build padrão da TUI não o chama (`packages/tui/package.json:9-10`, `packages/tui/native/darwin/README.md:10`, `packages/tui/native/darwin/build.sh:64`).
- `packages/tui/native/linux/build.sh` [em uso] [manual] — Regenera `linux-platform-x11.node` em `prebuilds/` via `build:native:linux`; o build padrão da TUI não o chama (`packages/tui/package.json:9-11`, `packages/tui/native/linux/README.md:12`, `packages/tui/native/linux/build.sh:62-65`).
- `packages/coding-agent/examples/extensions/doom-overlay/doom/build.sh` [em uso] [manual] — Regenera `doom.js` e `doom.wasm`, que já estão versionados. O exemplo orienta executar o script se `doom.js` estiver ausente; não foi encontrada chamada automática (`packages/coding-agent/examples/extensions/doom-overlay/doom-engine.ts:51-62`, `packages/coding-agent/examples/extensions/doom-overlay/doom/build.sh:152`).
- `packages/ai/scripts/check-model-data.ts` [em uso] [build] [ci] — Valida os dados gerados dos modelos antes da compilação offline do pacote, etapa também executada no CI (`packages/ai/package.json:76-78`, `package.json:20-21`, `.github/workflows/ci.yml:39`).
- `packages/ai/scripts/generate-test-image.ts` [sem uso/delete a confirmar] — Não foi encontrada chamada ao gerador no checkout. O PNG `red-circle.png` que ele gera já está versionado e é lido pelos testes; o uso da imagem não implica execução do script (`packages/ai/scripts/generate-test-image.ts:26-33`, `packages/ai/test/images.test.ts:33`).
- `packages/ai/scripts/hydrate-model-catalog.ts` [em uso] [testes] — Os testes importam e chamam `hydrateModelCatalog`. O comando padrão `npm run hydrate:model-data` usa `catalog/generate.ts`, não este script (`packages/ai/test/model-data-validation.test.ts:5,95-101`, `packages/ai/package.json:74`).
- `packages/ai/scripts/model-data.ts` [em uso] [build] [ci] [testes] — Módulo compartilhado, não comando independente: é importado pelo gerador do catálogo, pelo validador do build e pelos testes (`packages/ai/catalog/generate.ts:23`, `packages/ai/scripts/check-model-data.ts:5`, `packages/ai/test/model-data-validation.test.ts:13`, `.github/workflows/ci.yml:39`).
- `test.sh` [em uso] [ci] [testes] [manual] — Executa os testes em um ambiente isolado, sem chaves de API, e aceita um comando alternativo. É documentado para uso local e executado pelo workflow de CI (`test.sh:109-112`, `TESTING.md:19-22`, `.github/workflows/ci.yml:43`).

## `.github/workflows/`

O consumidor é o GitHub Actions pelos gatilhos declarados nos YAMLs. O status confirma a configuração no checkout, não que as Actions estejam habilitadas ou tenham rodado no remoto.

- `checks.yml` [em uso] [ci] — Verificações de segurança e links em push e PR para `main`, por agenda ou disparo manual (`.github/workflows/checks.yml:3-10,16,37,50,68`).
- `ci.yml` [em uso] [ci] — Build e testes em Linux em push e PR para `main` ou disparo manual (`.github/workflows/ci.yml:3-8,38-46`).
- `codeql.yml` [em uso] [ci] — Análise CodeQL em push e PR para `main`, por agenda ou disparo manual (`.github/workflows/codeql.yml:3-10,32-38`).
- `dependency-review.yml` [em uso] [ci] — Revisa dependências em PRs para `main` (`.github/workflows/dependency-review.yml:3-5,18`).
- `issue-triage-labels.yml` [em uso] — Processa etiquetas e atribuições ao reabrir ou etiquetar issues (`.github/workflows/issue-triage-labels.yml:3-5,62-77`).
- `npm-audit.yml` [em uso] [ci] — Audita dependências e assinaturas npm por agenda ou disparo manual (`.github/workflows/npm-audit.yml:3-6,25-31`).
- `remove-labels-on-close.yml` [em uso] — Remove `inprogress` e `untriaged` ao fechar issues (`.github/workflows/remove-labels-on-close.yml:3-5,19-21`).

## `.github/ISSUE_TEMPLATE/`

O consumidor é a interface do GitHub para abertura de issues. Os formulários não participam do build do Ciel.

- `bug.yml` [em uso] — Formulário para relatar bugs (`.github/ISSUE_TEMPLATE/bug.yml:1-2`).
- `contribution.yml` [em uso] — Formulário de proposta de contribuição; o guia pede uma issue antes do primeiro PR (`.github/ISSUE_TEMPLATE/contribution.yml:1-2`, `CONTRIBUTING.md:14`).
- `config.yml` [em uso] — Desabilita a abertura de issues em branco no seletor de formulários (`.github/ISSUE_TEMPLATE/config.yml:1`).

## `packages/coding-agent/lab/`

- `packages/coding-agent/lab/` [em uso] [manual] — Laboratório de avaliação do Codemode. `lab.ts` lista cenários, executa avaliações e consulta resultados; `scenarios/` define casos e critérios de avaliação, e `catalog/` fornece os dados de MCP usados por `extension.ts` para simular ferramentas nos cenários falsos. Não foi encontrada chamada no build padrão (`packages/coding-agent/lab/README.md:3-20,24-35,60-81`).

## `packages/coding-agent/schemas/`

- `packages/coding-agent/schemas/` [em uso] [testes] — Cinco JSON Schemas gerados (modelos, configurações, atalhos, temas e MCP) para validação e autocompletar no editor. Os testes leem os cinco arquivos versionados e os comparam com a saída do gerador. A documentação aponta para os esquemas hospedados em `pi.dev`. Para atualizar os arquivos locais, use `npm run generate:schemas` no pacote em vez de editá-los manualmente (`packages/coding-agent/test/config-schemas.test.ts:35-49`, `packages/coding-agent/docs/settings.md:5`, `packages/coding-agent/package.json:39`).

## Logger e telemetria

- `packages/telemetry/src/` [em uso] [build] [testes] — Contratos, armazenamento local em memória e renderização nativa. O Ciel consulta o recorder do Pi e usa `renderTrace()` (`packages/telemetry/src/render.ts:28`).
- `packages/telemetry/test/` [em uso] [testes] — Conformidade, propagação, métricas, consultas e renderização. Não depende do logger do Ciel.
- `packages/ai/src/telemetry.ts` [em uso condicional] [build] [testes] — Define a instrumentação `pi.ai.*` das requisições e blocos (`packages/ai/src/telemetry.ts:64,121`).
- `packages/coding-agent/src/core/diagnostics/run-trace.ts` [em uso] [build] [testes] — Eventos de execução e persistência por sessão. O SDK ativa o gravador do Pi por opção (`packages/coding-agent/src/core/sdk.ts:436`).
- `scripts/ciel-trace.ts` [em uso] [manual] [testes] — Leitor de eventos e conteúdo autorizado, chamado por `npm run trace` e `npm run trace:live` (`package.json:25-27`).
- `scripts/ciel-trace.test.ts` [em uso] [testes] — Exercita o leitor com arquivos temporários.
- `scripts/ciel-trace-live.test.mjs` [em uso condicional] [manual] [testes] — Testa a CLI e o leitor com servidor local; requer `CIEL_TEST_DEV_TRACE=1`, e `CIEL_TEST_TRACE_TMUX=1` para a TUI.
- `packages/coding-agent/examples/extensions/prompt-probe.ts` [em uso condicional] [manual] [testes] — Extensão de teste para verificar a instrução efetivamente enviada.

## Camada Go: `cmd/` e `internal/`

- `cmd/` [em uso] — Pontos de entrada dos executáveis Go. Por exemplo, `cmd/ciel-server` inicia o servidor e `cmd/ciel-executor` inicia o executor (`cmd/ciel-server/main.go:16-19`, `cmd/ciel-executor/main.go:18-40`).
- `internal/` [em uso] — Implementação Go usada por esses comandos, como `internal/server` e `internal/executor` (imports em `cmd/ciel-server/main.go:16` e `cmd/ciel-executor/main.go:18`).
- O núcleo do agente continua em TypeScript: `AgentSession`, em `packages/coding-agent/src/core/session/agent-session.ts`, coordena sessões, turnos e ferramentas (`docs/ciel.md:15-29,60`).

## Interface web, automação e dados de teste da raiz

- `web/` [em uso] [build] [testes] — Interface web do Ciel em React, servida pelo `ciel-server` Go junto da API HTTP/SSE. Tem alvos próprios de build e teste (`web/README.md:3-17`, `Makefile:23-30`).
- `scripts/` [em uso] — Automação da raiz, distinta de `packages/coding-agent/scripts/`. Inclui entradas de desenvolvimento, checagem e testes (`package.json:24-27,42`). A classificação é do diretório; os arquivos não foram todos auditados individualmente.
- `testdata/` [em uso] [testes] — Dados de teste versionados. `testdata/rpc/state.jsonl` é lido diretamente pelo teste Go de estado RPC (`internal/rpc/state_test.go:13`).
- `.husky/pre-commit` [em uso condicional] — Hook versionado do Git que verifica alterações no lockfile e roda `npm run check` antes do commit. O `prepare` do npm e `npm run build` podem configurar `core.hooksPath=.husky` no checkout principal. Na checagem deste checkout, `core.hooksPath` estava ausente e o caminho padrão resolvia para `.git/hooks/pre-commit`, não para `.husky/pre-commit` (`.husky/pre-commit:3-16`, `package.json:22,46`, `scripts/git-hooks.mjs:7-13`).
