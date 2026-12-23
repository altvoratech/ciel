# Ciel Development Rules

## Ciel

Ciel is an open-source coding agent for the terminal: a personal Linux CLI, run from this checkout (`altvoratech/ciel`, remote `origin`). No distribution, installers, publishing, release feeds or automatic updates are planned. Target this repository for issues, PRs and pushes.

The table describes the existing implementation. It does not assign a language to new components.

| Language | Current responsibilities |
| --- | --- |
| TypeScript on Node.js | TUI, agent loop, providers, SDK. `AgentSession` owns turns, delegation and session writes. |
| Go (`go/cmd/`, `go/internal/`) | Local commands, policy, approvals, indexes, project map, service bridges. |
| Rust (`rust/crates/env`, `rust/crates/bash-view`) | Files, processes, search and other native operations. |

- Implement shared behavior in the session runtime so terminal, print, RPC and future web clients agree.
- Keep the CLI independent of HTTP and Python. For a new component, evaluate the task's requirements first, then account for reuse, integration and maintenance. Before migrating an existing implementation to another language or changing defaults, demonstrate the need with measurements.
- Use `APP_NAME`, `APP_TITLE`, `CONFIG_DIR_NAME`, `ENV_AGENT_DIR`, `ENV_SESSION_DIR` and the path helpers in `packages/coding-agent/src/config.ts` for application identity and storage.
- Read [the architecture guide](docs/ciel.md) before migrating a feature and [the decisions](docs/decisoes/README.md) before replacing a mechanism. `ciel-pi` and `ciel-omp` are external references, never runtime dependencies.

## Find Code First

Query the project map before searching text or drawing a map by hand. It follows imports in TypeScript, Go, Rust and Python, and links documents to code.

| Question | `ciel_map` action |
| --- | --- |
| Where is it? | `files`, `symbols` with `query` |
| What breaks if I change or remove it? | `impact`, with `all: true` for indirect consumers |
| How are two files connected? | `trace` |
| Which documents must I update? | `docs` |

In an agent without `ciel_map`, run `project-map scan .` at the root and then `project-map impact <file>`. The map is static: it misses calls from shell, `package.json` and CI, and dynamic uses. Before removing a file, also run `git grep` for its name.

## Protocols

Read the contract before changing either side, and update it in the same commit.

- Session: JSONL tree, written only by the session runtime. [Session state](contracts/README.md#estado-da-sessão)
- RPC: JSONL over standard input and output, for `ciel prompt`, `ciel state` and clients. [Turns](contracts/README.md#turnos-em-uma-sessão-rpc)
- Approvals: `ciel-policy` decides in Go; the session shows the dialog and records the event. [Governance](contracts/README.md#governança-e-aprovações)
- Executor: private bridge from the session to `ciel-executor` and the Rust daemon `pi-env`. [Executor](contracts/README.md#executor-privado)
- Project map: `ciel-map` answers bounded queries over its own index. [Map](contracts/README.md#mapa-do-projeto)

Who starts each process and who decides: [protocols and data owners](docs/arquitetura/protocolos.md).

## Policies

- Approvals: a prompt or the Guardian only guides. The Go policy authorizes, and a missing interface is never consent. See [governance](docs/arquitetura/governanca.md).
- Secrets: never commit credentials or print their values. Keep upstream credentials out of Ciel builds. `gitleaks:allow` on a line is only for fake examples.
- Profiles: test against temporary profiles, never against a real Pi or Ciel home.
- Documentation: a commit that changes code includes a document that the map links to it, or the changelog when there is none. If nothing changes for the reader, add the line `Docs-Impact: none - <reason>` (10 characters or more) to the commit message. Never use it to skip a document that is now wrong.
- Root: only the files and folders accepted by `go/internal/docguard/rules.go`. Guides go to `docs/`, plans to `plan/`, exports to the profile.

`ciel-docguard`, the documentation guard, enforces secrets, documentation, root and local links in the hooks and in CI. See [the rules](docs/testes.md#guardião-de-documentação).

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text (e.g., "Thanks @user" not "Thanks so much @user!")
- Technical prose only, be direct
- Use concise, clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example or short trace, then solution. State why the solution is necessary and distinguish it from optional complexity.
- Prefer concrete behavior and small illustrations over abstract summaries, dense terminology, or unexplained lists of changes.
- When the user asks a question, answer it first before making edits or running implementation commands.
- Distinguish a preference from a requirement. If a different option better serves the user's goal, recommend it and explain the trade-off. Do not treat a preference as a veto or a recommendation as permission to disregard a requirement.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected, and when asked to investigate or audit. Do not rely on search snippets for broad changes.
- Before recommending a fix design, check how sibling implementations (other adapters, providers, commands) handle the same concern, and follow that pattern. If you deviate, say why.
- No `any` unless absolutely necessary.
- Never tell the members of a typed union apart with `in` (`"report" in entry`): make it a tagged union (a `kind` field) and switch on the tag. `in` is only for values of unknown type at a trust boundary (wire input, files, Node errors), for feature detection, and for stored or frozen wire formats that a version bump would have to change (say so in a comment).
- No runtime checks of values whose types TypeScript already guarantees (no `typeof`/`instanceof`/`Array.isArray`/shape guards on typed parameters, typed callback results or typed declarations). Validate only at decided trust boundaries (wire input, schema-checked arguments and params).
- Never compare values by serializing them (`JSON.stringify`, canonical JSON, a joined text key): it allocates on every comparison, also when nothing changed. Compare by identity where the value is shared, else field by field (a set of names: same size and each name in the other). Where a text key is unavoidable (a `Map` key), build it once and keep it.
- Inline single-line helpers that have only one call site.
- Check node_modules for external API types; don't guess.
- **No inline imports** (`await import()`, `import("pkg").Type`, dynamic type imports). Top-level imports only.
- In `packages/coding-agent`, resolve package assets through helpers in `src/config.ts`. Do not use `__dirname` directly; the helpers account for source checkouts, npm installations, and standalone binaries.
- Never remove or downgrade code to fix type errors from outdated deps; upgrade the dep instead.
- Use only erasable TypeScript syntax (Node strip-only mode) in code checked by the root config (`packages/*/src`, `packages/*/test`, `packages/coding-agent/examples`): no parameter properties, `enum`, `namespace`/`module`, `import =`, `export =`, or other constructs needing JS emit. Use explicit fields with constructor assignments.
- Always ask before removing functionality or code that appears intentional.
- Do not preserve backward compatibility unless the user asks for it.
- Never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`). Add defaults to `TUI_KEYBINDINGS` (`packages/tui`) or `APP_KEYBINDINGS` (`packages/coding-agent`) so they stay configurable.
- Never modify `packages/ai/src/models.generated.ts` directly; update the catalog definitions in `packages/ai/catalog/` instead (see its README), then regenerate. Including the resulting `models.generated.ts` diff is always OK, even if regeneration includes unrelated upstream model metadata changes. The generated model data in `packages/ai/src/providers/data/` is gitignored: never stage it, and don't look for it in git history.

## Reviews

- When reviewers (subagents or other sessions) report while others are still reviewing, do not summarize or relay their findings piecemeal. Wait until every report is in, then give one report that covers all of them.

## Commands

- After code changes (not docs), and before every commit: `npm run check` at the repository root (full output, no tail). It runs Biome with --write, incremental TypeScript and the repository checks. Fix all findings before committing. Tests are separate.
- Vitest files in coding-agent share worker processes. Leave nothing behind: use `vi.stubEnv`, `vi.stubGlobal` and `vi.spyOn`, never assign `process.env`. Read [the worker rules](docs/testes.md#workers-do-vitest) before writing a mock, a support module or a test that depends on module state.
- Builds and tests use only the pinned versions: `scripts/tasks.mjs` fetches the exact Go and Rust, and refuses another Node or npm and npm modules that differ from the lockfile ([pinned versions](docs/testes.md#versões-fixadas)). Fix the machine with the command shown; never change a pin or the check to get past it.
- Builds, checks and tests are npm scripts; `scripts/tasks.mjs` holds their order and prerequisites. Add a task there and a script of the same name in `package.json`. Several at once: `node scripts/tasks.mjs test:go test:rust`.
- Run `npm run build` for a first build; `npm run build:offline` reuses local catalogs. `npm run build:ts` updates TypeScript only. `./scripts/ciel-dev.sh` runs the TypeScript sources and first rebuilds the changed Go and Rust binaries (`npm run build:native`; a no-op takes under a second); a compile error stops it. Outside it (tests, smoke runs with `CIEL_EXECUTOR=rust`), rebuild with `npm run build:native` after changes to Go code (`go/cmd`, `go/internal`) or `rust/crates`, and bundles still need `npm run build:offline`. Use `npm run check:go` for Go formatting and vet.
- After identity, authentication, packaging or session changes, rebuild (`npm run build:offline`) and run `CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs bin/ciel` from the repository root. The script uses a local model fixture and a clean environment, and tests the bundle, not the source. Without the binary argument it skips every Go CLI check.
- Never run `npm test` unless requested by the user.
- `./test.sh` needs `rg` (ripgrep) and `fd` on `PATH`. Its isolated home has no tools and coding-agent tests run offline. If Ciel already installed both, run `PATH="$PATH:$HOME/.ciel/agent/bin" ./test.sh`.
- Never run the full vitest suite directly: it includes e2e tests that activate when endpoint/auth env vars are present. For all non-e2e tests, run `./test.sh` from the repo root. It runs workspace and script tests. Otherwise run specific tests from the package root:
  - Vitest: `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/specific.test.ts`
  - `packages/tui` (`node:test`): `node --test test/specific.test.ts`
- If you create or modify a test file, run it and iterate on test or implementation until it passes.
- For `packages/coding-agent/test/suite/`, use `test/suite/harness.ts` + the faux provider. No real provider APIs, keys, or paid tokens.
- When regressions tests for fixing a github issue, add a comment with the github issue number next to the test.
- For ad-hoc scripts, `write` them to a temp file (e.g. `/tmp`), run, edit if needed, remove when done. Don't embed multi-line scripts in `bash` commands.
- Never commit unless the user asks.

## Dependency and Install Security

- Treat npm dep and lockfile changes as reviewed code. Direct registry deps, including internal workspace deps, stay pinned to exact versions.
- When updating `undici`, you MUST read its changelog/release notes for the target version and evaluate whether any changes may affect functionality before applying the update.
- Hydrate/update locally with `npm install --ignore-scripts`; clean/CI-style with `npm ci --ignore-scripts`. Don't run lifecycle scripts unless the user asks.
- If dep metadata changes, refresh `package-lock.json` with `npm install --package-lock-only --ignore-scripts`.
- If `packages/coding-agent/install-lock/` needs regen, run `node scripts/generate-coding-agent-install-lock.mjs` (verify with `--check` or `npm run check`). New deps with lifecycle scripts require review and an explicit allowlist entry in that script; never add one silently.
- Git hooks live in `.husky/` (tracked). In the main checkout, `npm install` (`prepare`), `npm run build`, `build:offline` and `build:native` set `core.hooksPath` to `.husky` if unset (`scripts/git-hooks.mjs`). Linked worktrees share this setting and never change it during setup. To enable the hooks for one commit without changing shared config, use `git -c core.hooksPath=.husky commit`.
- Pre-commit blocks lockfile commits unless `PI_ALLOW_LOCKFILE_CHANGE=1`. Don't bypass unless the user wants the lockfile change committed.

## Git

Multiple sessions can share a checkout. Git shows changes, not which session made them. Use the scope the user authorized, not guessed authorship.

Staging and committing:

- Inspect `git status` and review staged and unstaged changes separately, including untracked files and partially staged paths. Preserve unrelated changes. If the requested scope is unclear, show the affected paths and ask before changing the index.
- A request to validate is not permission to stage. Bulk staging requires explicit authorization covering the full set of changes. Do not ask again if the user already authorized that exact scope and it has not changed.
- Commit only on request. Review `git diff --cached` against the requested scope before committing. If the index contains unrelated changes, stop and ask rather than silently committing or unstaging them. Staging does not authorize a commit; a commit does not authorize a push.
- `packages/ai/src/models.generated.ts` may always be included alongside your files.
- The hooks in `.husky/` run on commit and push ([what each one checks](docs/testes.md#hooks-do-git)). Fix what they report.
- After each push, compare local and `origin` branches with the current `origin/main` and report pending Ciel merges and open PRs. Distinguish branches inherited from Pi from Ciel work. Do not merge or delete branches without an explicit request.
- Message format: `{feat,fix,docs}[(ai,tui,agent,coding-agent)]: <commit message> (optionally multiple lines)`. Message is informative and concise.

Never run (destroys other agents' work or bypasses checks):

- `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git commit --no-verify`.

If rebase conflicts occur:

- Resolve conflicts only in files you modified.
- If a conflict is in a file you did not modify, abort and ask the user.
- Never force push.

## Issues and PRs

See `.github/CONTRIBUTING.md` for how to report problems and submit changes.

When reviewing PRs:

- Do not run `gh pr checkout`, `git switch`, or otherwise move the worktree to the PR branch unless the user explicitly asks.
- Use `gh pr view`, `gh pr diff`, `gh api`, and local `git show`/`git diff` against fetched refs to inspect PR metadata, commits, and patches without changing branches.
- If you need PR file contents, fetch/read them into temporary files or use `git show <ref>:<path>` without switching branches.

When creating issues:

- Add `pkg:*` labels for affected packages (`pkg:agent`, `pkg:ai`, `pkg:coding-agent`, `pkg:tui`); use all that apply.

When posting issue/PR comments:

- Write the comment to a temp file and post with `gh issue/pr comment --body-file` (never multi-line markdown via `--body`).
- Keep comments concise, technical, in the user's tone.
- End every AI-posted comment with the AI-generated disclaimer line specified by the originating prompt (e.g. `This comment is AI-generated by `/wr``).

When closing issues via commit:

- Include `fixes #<number>` or `closes #<number>` in the message so merging auto-closes the issue. For multiple issues, repeat the keyword per issue (`closes #1, closes #2`); a shared keyword (`closes #1, #2`) only closes the first.

## Testing Interactive Mode with tmux

For testing the interactive mode, load and follow [.ciel/skills/interactive-testing.md](.ciel/skills/interactive-testing.md).

## Changelog

Location: the root `CHANGELOG.md` records this fork's changes; `packages/*/CHANGELOG.md` (one per package) keeps each package's history.

Sections under `## [Unreleased]`: `### Breaking Changes` (API changes requiring migration), `### Added`, `### Changed`, `### Fixed`, `### Removed`.

Rules:

- All new entries go under `## [Unreleased]`. Read the full section first and append to existing subsections; never duplicate them.
- Released version sections (e.g. `## [0.12.2]`) are immutable; never modify them.
- Do not create changelog entries when the work targets a branch other than `main`

Attribution:

- Internal (from issues): `Fixed foo bar ([#123](https://github.com/altvoratech/ciel/issues/123))`
- External contributions: `Added feature X ([#456](https://github.com/altvoratech/ciel/pull/456) by [@username](https://github.com/username))`
- Keep `earendil-works/pi` URLs for issues and PRs that belong to upstream.

## Pi Sync

Ciel is built on Pi, whose source lives in `packages/`. Nothing from `@earendil-works/*` comes from npm. [Why each package stays](docs/arquitetura/runtime-pi.md#pacotes-herdados).

- `earendil-works/pi` (remote `upstream`) is a read-only sync source. Bring selected commits with `git cherry-pick -x`, as described in [Sincronizar com o Pi](docs/ciel.md#sincronizar-com-o-pi). Do not merge it whole. A cherry-pick skips the commit hooks: run `npm run docs-guard range origin/main..HEAD` before pushing.
- Keep `@earendil-works/*` workspace imports and the `pi` extension manifest format: renaming them makes every sync conflict.
- Extend Pi's TUI, agent loop, providers and SDK instead of writing a second one ([ADR-001](docs/decisoes/001-pi-como-base.md)).

## User Override

If a request conflicts with a mandatory project rule, explain the conflict and get explicit confirmation before making an exception. A preference or description of the current implementation is not a mandatory rule. Confirmation does not override enforcement by the Go policy or authorize bypassing checks.
