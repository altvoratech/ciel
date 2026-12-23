package docguard

import (
	"cmp"
	"fmt"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/altvoratech/ciel/internal/projectmap"
)

var (
	codePath   = regexp.MustCompile(`^(?:(?:go/(?:cmd|internal)|rust/crates/[^/]+|scripts|\.husky|web/client)/|packages/[^/]+/(?:src|prompts)/|Makefile$)`)
	promptPath = regexp.MustCompile(`^packages/[^/]+/prompts/`)
	testPath   = regexp.MustCompile(`(?:^|/)(?:test|tests|testdata)/|_test\.go$|\.test\.[^/]+$`)
	livingPath = regexp.MustCompile(`^(?:README\.md$|\.github/SECURITY\.md$|(?:contracts|docs)/|packages/[^/]+/(?:README\.md$|docs/))`)
	// Records of past work. They cite code, but nobody updates them when it changes.
	historyPath = regexp.MustCompile(`^docs/(?:roteiro\.md$|auditoria-documental\.md$|investigacoes/|decisoes/)`)
	docsImpact  = regexp.MustCompile(`^Docs-Impact: none - (.+)$`)
)

const (
	// generatedModels may go with any commit (see AGENTS.md).
	generatedModels = "packages/ai/src/models.generated.ts"
	// scissors starts the diff that `git commit --verbose` shows and then discards.
	scissors = "# ------------------------ >8 ------------------------"
	// minReason refuses empty excuses such as "n/a".
	minReason = 10
	// shownDocs keeps the message short for folders with many documents.
	shownDocs = 5
)

// Code selects the paths whose change needs a document.
func Code(changed []string) []string {
	var code []string
	for _, name := range changed {
		if codePath.MatchString(name) && !testPath.MatchString(name) && name != generatedModels &&
			(path.Ext(name) != ".md" || promptPath.MatchString(name)) {
			code = append(code, name)
		}
	}
	return code
}

// Living reports whether a document describes the current behavior.
func Living(doc string) bool { return livingPath.MatchString(doc) && !historyPath.MatchString(doc) }

// Coverage blocks each changed folder of code whose documents did not change in the same commit. Folders without a
// document need the changelog. cover comes from the project map, limited to living documents.
func Coverage(changed []string, cover map[string]projectmap.DocCoverage, message string) []Finding {
	if justified(message) {
		return nil
	}
	groups := map[string][]string{}
	for _, name := range Code(changed) {
		groups[path.Dir(name)] = append(groups[path.Dir(name)], name)
	}
	var found []Finding
	for _, dir := range slices.Sorted(maps.Keys(groups)) {
		docs := candidates(groups[dir], cover)
		if len(docs) == 0 {
			docs = []string{"CHANGELOG.md"}
			if parts := strings.Split(dir, "/"); parts[0] == "packages" {
				docs = append(docs, path.Join(parts[0], parts[1], "CHANGELOG.md"))
			}
		}
		if slices.ContainsFunc(docs, func(doc string) bool { return slices.Contains(changed, doc) }) {
			continue
		}
		more := ""
		if len(docs) > shownDocs {
			more = fmt.Sprintf(" (e mais %d)", len(docs)-shownDocs)
			docs = docs[:shownDocs]
		}
		found = append(found, Finding{"documentação", dir, fmt.Sprintf(
			"o código mudou sem o documento. Atualize um destes: %s%s. Se nada muda para quem lê, acrescente à mensagem do commit: Docs-Impact: none - <motivo com %d letras ou mais>",
			strings.Join(docs, ", "), more, minReason), true})
	}
	return found
}

// candidates lists the documents of a folder, first those that link to a changed file.
func candidates(names []string, cover map[string]projectmap.DocCoverage) []string {
	direct := map[string]bool{}
	for _, name := range names {
		for _, doc := range cover[name].Docs {
			direct[doc] = direct[doc] || cover[name].Via == "file"
		}
	}
	return slices.SortedFunc(maps.Keys(direct), func(a, b string) int {
		if direct[a] != direct[b] {
			if direct[a] {
				return -1
			}
			return 1
		}
		return cmp.Compare(a, b)
	})
}

func justified(message string) bool {
	for line := range strings.Lines(message) {
		line = strings.TrimSpace(line)
		if line == scissors {
			return false
		}
		// A reason that starts with "<" is the placeholder of the blocking message.
		if match := docsImpact.FindStringSubmatch(line); match != nil && !strings.HasPrefix(match[1], "<") &&
			utf8.RuneCountInString(strings.TrimSpace(match[1])) >= minReason {
			return true
		}
	}
	return false
}
