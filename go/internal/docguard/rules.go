package docguard

import (
	"fmt"
	"os"
	"path"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/projectmap"
)

// The root holds only what tools run from there and what a reader opens first.
var (
	rootFiles = []string{
		".gitattributes", ".gitignore", ".npmrc", "AGENTS.md", "CHANGELOG.md", "LICENSE", "README.md",
		"biome.json", "mise.lock", "mise.toml", "package-lock.json", "package.json", "test.sh", "tsconfig.base.json",
		"tsconfig.json", "vitest.base.ts", "vitest.config.ts", "vitest.shared-setup.ts", "vitest.support-hooks.ts",
	}
	rootDirs = []string{".ciel", ".github", ".husky", "contracts", "docs", "go", "packages", "plan", "rust", "scripts", "testdata", "web"}
	// packages/ is left out: the inherited Pi guides have old broken links.
	linkedDirs = []string{".ciel", ".github", "contracts", "docs", "plan"}
)

// Root blocks versioned files and folders outside the accepted list.
func Root(index []string) []Finding {
	var found []Finding
	seen := map[string]bool{}
	for _, name := range index {
		top, _, nested := strings.Cut(name, "/")
		if seen[top] || (nested && slices.Contains(rootDirs, top)) || (!nested && slices.Contains(rootFiles, top)) {
			continue
		}
		seen[top] = true
		found = append(found, Finding{"raiz", top, "não pertence à raiz; mova para docs/, scripts/ ou outra pasta do projeto", true})
	}
	return found
}

// Loose checks root names missing from the sorted Git index or workspace inventory.
// Even ignored exports block, but their contents never enter the check.
func Loose(dir string, checked []string, visible func(string) bool) ([]Finding, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var found []Finding
	for _, entry := range entries {
		name := entry.Name()
		ext := path.Ext(name)
		if entry.IsDir() || (ext != ".md" && ext != ".html") || slices.Contains(rootFiles, name) {
			continue
		}
		if visible != nil && !visible(name) {
			continue
		}
		if _, ok := slices.BinarySearch(checked, name); !ok {
			found = append(found, Finding{"raiz", name, "arquivo solto na raiz; mova guias para docs/ e exportações para fora do repositório", true})
		}
	}
	return found, nil
}

// Links blocks local links whose target is not in the index. read returns the content of documents.
func Links(index []string, read func([]string) (map[string][]byte, error)) ([]Finding, error) {
	known := map[string]bool{".": true}
	for _, name := range index {
		for ; !known[name]; name = path.Dir(name) {
			known[name] = true
		}
	}
	docs := slices.DeleteFunc(slices.Clone(index), func(name string) bool {
		top, _, nested := strings.Cut(name, "/")
		return path.Ext(name) != ".md" || (nested && !slices.Contains(linkedDirs, top))
	})
	texts, err := read(docs)
	if err != nil {
		return nil, err
	}
	var found []Finding
	for _, doc := range docs {
		for _, link := range projectmap.MarkdownLinks(texts[doc]) {
			if !known[projectmap.LinkTarget(doc, link)] {
				found = append(found, Finding{"links", doc, fmt.Sprintf("o destino %q não existe na árvore verificada", link), true})
			}
		}
	}
	return found, nil
}
