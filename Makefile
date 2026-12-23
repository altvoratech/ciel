.PHONY: toolchain toolchain-fresh toolchain-review build dev dev-trace trace ciel ciel-offline build-executor build-web check lint docs-guard test test-go test-rust test-race test-contract test-integration test-dev test-web coverage verify-cli verify

BASH_VIEW = --locked --manifest-path rust/Cargo.toml -p ciel-bash-view --target-dir build/bash-view

# Every Go and Rust command uses exactly the pinned version, in any folder: a newer local Go is replaced, and
# rustup uses the workspace pin even when invoked from the checkout root.
export GOTOOLCHAIN := go$(shell awk '/^go /{print $$2}' go/go.mod)
export RUSTUP_TOOLCHAIN := $(shell sed -n 's/^channel = "\(.*\)"/\1/p' rust/rust-toolchain.toml)

toolchain:
	@node scripts/toolchain.mjs

# The pinned versions must be reviewed every 30 days. toolchain-review needs network; toolchain-fresh does not.
toolchain-fresh toolchain-review:
	@node scripts/toolchain.mjs --$(@:toolchain-%=%)

# go -C go install skips the link step when a binary is current, so an unchanged rebuild takes a fraction of a second.
build: toolchain
	node scripts/git-hooks.mjs
	GOBIN=$(CURDIR)/bin go -C go install ./cmd/...
	cargo build $(BASH_VIEW) --release
	install -C -m 755 build/bash-view/release/ciel-bash-view bin/ciel-bash-view

ciel: build-executor
	npm run build:ciel

ciel-offline: build-executor
	npm run build:ciel:offline

dev:
	./scripts/ciel-dev.sh $(ARGS)

dev-trace:
	npm run dev:trace -- $(ARGS)

trace:
	npm run trace -- $(ARGS)

check: toolchain
	@files="$$(gofmt -l go/cmd go/internal)" && { test -z "$$files" || { echo "$$files"; exit 1; }; }
	go -C go vet ./...
	npm run check

# Strict static analysis. The Rust daemon comes from Pi and is not reformatted, so its syncs stay free of conflicts.
lint: check
	go -C go tool staticcheck ./...
	go -C go mod verify
	go -C go mod tidy -diff
	cargo clippy $(BASH_VIEW) --all-targets -- -D warnings
	cargo fmt --check --manifest-path rust/Cargo.toml -p ciel-bash-view
	cd rust && cargo clippy -p pi-env --locked --all-targets -- -D warnings

# Git hooks run explicit Git-only modes, without a Rust build or a working-tree scan.
ifeq ($(or $(firstword $(ARGS)),workspace),workspace)
docs-guard: toolchain
endif
docs-guard:
	$(if $(filter workspace,$(or $(firstword $(ARGS)),workspace)),npm --prefix packages/env run build:daemon)
	go -C go run ./cmd/ciel-docguard $(or $(ARGS),workspace)

test: test-go test-rust test-contract test-integration test-web

build-web: build
	npm --prefix web run build

test-web: build-web
	npm --prefix web run check
	npm --prefix web run verify
	node web/smoke.mjs

test-go: toolchain
	go -C go test ./...

test-race: toolchain
	go -C go test -race ./...

test-rust: toolchain
	cargo test $(BASH_VIEW)
	cd rust && cargo test -p pi-env --locked

build-executor: build
	npm --prefix packages/env run build:daemon

test-contract: build-executor
	CIEL_EXECUTOR=rust node scripts/ciel-read-contract.mjs
	cd packages/env && node ../../node_modules/vitest/dist/cli.js --run test/local.test.ts test/connection.test.ts test/process.test.ts test/remote-abort.test.ts
	go -C go test -race -count=1 ./internal/executor ./cmd/ciel-executor ./internal/projectmap ./cmd/ciel-map

test-integration: build-executor
	CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs bin/ciel
	cd packages/coding-agent && CIEL_EXECUTOR=rust node ../../node_modules/vitest/dist/cli.js --run test/bash-view.test.ts test/suite/agent-session-governance.test.ts test/suite/agent-session-executor.test.ts test/suite/agent-session-bash-persistence.test.ts test/suite/agent-session-modes.test.ts test/suite/agent-session-delegate.test.ts test/suite/plan-tracking.test.ts test/suite/native-subagent.test.ts test/suite/native-session-controls.test.ts test/suite/native-runtime-tools.test.ts test/suite/tasklist-panel.test.ts test/git-runner.test.ts test/git-checkpoint.test.ts test/git-merge-and-resolve.test.ts test/qwen-levels.test.ts test/system-prompt-updates.test.ts

# The same conversation as test-integration, on the TypeScript sources through scripts/ciel-dev.sh.
test-dev:
	CIEL_EXECUTOR=rust node scripts/ciel-smoke.mjs --source

coverage: build-web
	mkdir -p coverage
	go -C go test -coverprofile=../coverage/go.out ./...
	go -C go tool cover -func=../coverage/go.out
	go -C go build -cover -o ../bin/ciel-cover ./cmd/ciel
	@dir="$$(mktemp -d "$(CURDIR)/coverage/cli.XXXXXXXX")" && \
		GOCOVERDIR="$$dir" node scripts/ciel-smoke.mjs bin/ciel-cover && \
		go -C go tool covdata percent -i="$$dir"
	go -C go build -cover -o ../bin/ciel-server-cover ./cmd/ciel-server
	@dir="$$(mktemp -d "$(CURDIR)/coverage/web.XXXXXXXX")" && \
		GOCOVERDIR="$$dir" node web/smoke.mjs bin/ciel-server-cover && \
		go -C go tool covdata percent -i="$$dir"

verify-cli: lint test-race test-rust test-contract test-integration test-dev

verify: verify-cli test-web
