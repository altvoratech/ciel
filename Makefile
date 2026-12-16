.PHONY: build check test test-go test-rust test-race test-contract test-integration coverage verify

build:
	go build -o .artifacts/ ./cmd/...

check:
	@files="$$(gofmt -l cmd internal)" && { test -z "$$files" || { echo "$$files"; exit 1; }; }
	go vet ./...
	npm run check

test: test-go test-rust test-contract test-integration

test-go:
	go test ./...

test-race:
	go test -race ./...

test-rust:
	cd packages/env/daemon && cargo test --locked

test-contract:
	npm --prefix packages/env run build:daemon
	node scripts/ciel-read-contract.mjs
	cd packages/env && node ../../node_modules/vitest/dist/cli.js --run test/conformance.test.ts test/differential.test.ts test/process.test.ts test/remote-abort.test.ts

test-integration: build
	node scripts/ciel-smoke.mjs .artifacts/ciel
	cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-governance.test.ts

coverage: build
	mkdir -p coverage
	go test -coverprofile=coverage/go.out ./...
	go tool cover -func=coverage/go.out
	go build -cover -o .artifacts/ciel-cover ./cmd/ciel
	@dir="$$(mktemp -d "$(CURDIR)/coverage/cli.XXXXXXXX")" && \
		GOCOVERDIR="$$dir" node scripts/ciel-smoke.mjs .artifacts/ciel-cover && \
		go tool covdata percent -i="$$dir"

verify: check test-race test-rust test-contract test-integration
