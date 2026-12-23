package docguard

import (
	"slices"
	"strings"
	"testing"

	"github.com/altvoratech/ciel/internal/projectmap"
)

func TestCodeAndLivingDocuments(t *testing.T) {
	code := []string{
		".husky/pre-commit", "Makefile", "go/cmd/ciel/main.go", "go/internal/policy/policy.go", "packages/ai/src/a.ts",
		"packages/coding-agent/prompts/core/base.md", "rust/crates/env/src/main.rs", "rust/crates/bash-view/src/main.rs", "scripts/check.mjs", "web/client/app.ts",
	}
	other := []string{
		"docs/uso.md", "go/internal/policy/policy_test.go", "go/internal/x/README.md", "go/internal/x/testdata/a.json", "package.json",
		"packages/ai/src/models.generated.ts", "packages/ai/test/a.ts", "scripts/check.test.mjs", "testdata/a.go", "web/client/app.test.ts",
	}
	if got := Code(append(slices.Clone(code), other...)); !slices.Equal(got, code) {
		t.Fatalf("%q", got)
	}
	for doc, want := range map[string]bool{
		"README.md": true, ".github/SECURITY.md": true, "contracts/README.md": true, "docs/uso.md": true, "docs/arquitetura/governanca.md": true,
		"packages/ai/README.md": true, "packages/coding-agent/docs/rpc.md": true,
		"AGENTS.md": false, "CHANGELOG.md": false, "plan/a.md": false, "docs/roteiro.md": false, "docs/investigacoes/a.md": false,
		"docs/decisoes/001-a.md": false, "docs/auditoria-documental.md": false, "packages/ai/CHANGELOG.md": false, ".ciel/skills/a.md": false,
	} {
		if Living(doc) != want {
			t.Errorf("%s: %v", doc, !want)
		}
	}
}

func TestCoverage(t *testing.T) {
	const policy, plain, inPackage = "go/internal/policy/policy.go", "go/internal/plain/a.go", "packages/ai/src/a.ts"
	cover := map[string]projectmap.DocCoverage{
		policy:                      {Via: "file", Docs: []string{"docs/arquitetura/governanca.md"}},
		"go/internal/policy/old.go": {Via: "directory", Docs: []string{"docs/uso.md"}},
		plain:                       {Via: "none"},
		inPackage:                   {Via: "none"},
	}
	for name, tc := range map[string]struct {
		changed []string
		message string
		want    []string
	}{
		"code alone":                 {[]string{policy}, "fix: x", []string{"go/internal/policy"}},
		"with its document":          {[]string{policy, "docs/arquitetura/governanca.md"}, "fix: x", nil},
		"document of the neighbor":   {[]string{policy, "go/internal/policy/old.go", "docs/uso.md"}, "fix: x", nil},
		"only the changelog":         {[]string{policy, "CHANGELOG.md"}, "fix: x", []string{"go/internal/policy"}},
		"unrelated document":         {[]string{policy, "docs/testes.md"}, "fix: x", []string{"go/internal/policy"}},
		"deleted file":               {[]string{"go/internal/policy/old.go"}, "fix: x", []string{"go/internal/policy"}},
		"uncovered":                  {[]string{plain}, "fix: x", []string{"go/internal/plain"}},
		"uncovered with changelog":   {[]string{plain, "CHANGELOG.md"}, "fix: x", nil},
		"package changelog":          {[]string{inPackage, "packages/ai/CHANGELOG.md"}, "fix: x", nil},
		"changelog of other package": {[]string{plain, "packages/ai/CHANGELOG.md"}, "fix: x", []string{"go/internal/plain"}},
		"two groups":                 {[]string{policy, plain}, "fix: x", []string{"go/internal/plain", "go/internal/policy"}},
		"only tests":                 {[]string{"go/internal/policy/policy_test.go"}, "fix: x", nil},
		"reason":                     {[]string{policy, plain}, "fix: x\n\nDocs-Impact: none - refatoração sem efeito externo\n", nil},
		"no reason":                  {[]string{policy}, "fix: x\n\nDocs-Impact: none", []string{"go/internal/policy"}},
		"short reason":               {[]string{policy}, "fix: x\n\nDocs-Impact: none - não          ", []string{"go/internal/policy"}},
		"template placeholder":       {[]string{policy}, "fix: x\n\nDocs-Impact: none - <motivo com 10 letras ou mais>", []string{"go/internal/policy"}},
		"commented reason":           {[]string{policy}, "fix: x\n# Docs-Impact: none - refatoração sem efeito", []string{"go/internal/policy"}},
		"reason in the verbose diff": {[]string{policy}, "fix: x\n# ------------------------ >8 ------------------------\nDocs-Impact: none - refatoração sem efeito", []string{"go/internal/policy"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := Coverage(tc.changed, cover, tc.message)
			if !slices.Equal(paths(got, true), tc.want) || len(paths(got, false)) != 0 {
				t.Fatalf("%+v", got)
			}
		})
	}
	got := Coverage([]string{policy, "go/internal/policy/old.go"}, cover, "")
	if len(got) != 1 || !strings.Contains(got[0].Message, "docs/arquitetura/governanca.md, docs/uso.md") || !strings.Contains(got[0].Message, "Docs-Impact: none - ") {
		t.Fatalf("%+v", got)
	}
}

func TestCoverageShowsFiveDocuments(t *testing.T) {
	docs := []string{"docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md", "docs/e.md", "docs/f.md"}
	got := Coverage([]string{"go/cmd/x/a.go"}, map[string]projectmap.DocCoverage{"go/cmd/x/a.go": {Via: "directory", Docs: docs}}, "")
	if len(got) != 1 || !strings.Contains(got[0].Message, "docs/e.md") || strings.Contains(got[0].Message, "docs/f.md") {
		t.Fatalf("%+v", got)
	}
}
