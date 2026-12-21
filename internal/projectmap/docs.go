package projectmap

import (
	"context"
	"database/sql"
	"maps"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/storage"
)

// Bump docParser when document facts change meaning, so cached files are parsed again.
const docParser = 1

var (
	inlineCode = regexp.MustCompile("`[^`\n]*`")
	// <...>, or a target without spaces that may hold one level of parentheses; then an optional title.
	markdownLink = regexp.MustCompile(`\[[^\]]*\]\(\s*(<[^>]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`)
	htmlLink     = regexp.MustCompile(`(?:href|src)="([^"]+)"`)
	lineSuffix   = regexp.MustCompile(`:\d+(?:-\d+)?$`)
	externalLink = regexp.MustCompile(`(?i)^(?:[a-z][a-z0-9+.-]*:|//)`)
)

// MarkdownLinks returns the local targets of a document's links as written, decoded and without anchors. It skips
// code and external addresses.
func MarkdownLinks(b []byte) []string {
	var text strings.Builder
	fence := ""
	for line := range strings.Lines(string(b)) {
		start := strings.TrimLeft(line, " \t")
		if marker := start[:min(3, len(start))]; marker == "```" || marker == "~~~" {
			if fence == "" {
				fence = marker
			} else if fence == marker {
				fence = ""
			}
			continue
		}
		if fence == "" {
			text.WriteString(inlineCode.ReplaceAllString(line, ""))
		}
	}
	var links []string
	for _, pattern := range []*regexp.Regexp{markdownLink, htmlLink} {
		for _, match := range pattern.FindAllStringSubmatch(text.String(), -1) {
			target, _, _ := strings.Cut(strings.Trim(match[1], "<>"), "#")
			target, _, _ = strings.Cut(target, "?")
			target = lineSuffix.ReplaceAllString(target, "")
			if target == "" || externalLink.MatchString(target) {
				continue
			}
			if decoded, err := url.PathUnescape(target); err == nil {
				target = decoded
			}
			links = append(links, target)
		}
	}
	return links
}

// LinkTarget is the repository path of a link written in doc. A path that starts with ".." leaves the repository.
func LinkTarget(doc, link string) string {
	if strings.HasPrefix(link, "/") {
		return path.Clean(strings.TrimLeft(link, "/"))
	}
	return path.Join(path.Dir(doc), link)
}

// documents indexes the files and folders that documents link to. Links between documents say nothing about code, and
// a link to the root would cover everything. This stays apart from UsedBy: a citation is not a consumer.
func documents(inputs map[string]facts) map[string][]string {
	linked := map[string][]string{}
	for _, doc := range slices.Sorted(maps.Keys(inputs)) {
		for _, link := range inputs[doc].Docs {
			target := LinkTarget(doc, link)
			if ext := path.Ext(target); ext == ".md" || ext == ".mdx" || target == "." || strings.HasPrefix(target, "..") {
				continue
			}
			if !slices.Contains(linked[target], doc) {
				linked[target] = append(linked[target], doc)
			}
		}
	}
	return linked
}

// DocCoverage names the documents to review when a path changes. Via is "file" for a document that links the path,
// "directory" for one that links its folder, a file beside it or the nearest linked folder above, and "none".
type DocCoverage struct {
	Via  string
	Docs []string
}

// Docs finds the documents that cover each path, which may no longer exist. accept, when set, limits the documents.
func (i *Index) Docs(ctx context.Context, paths []string, accept func(doc string) bool) (map[string]DocCoverage, error) {
	result := make(map[string]DocCoverage, len(paths))
	err := i.view(ctx, func(_ *sql.Tx, p *project) {
		for _, name := range paths {
			result[name] = p.coverage(name, accept)
		}
	})
	return result, err
}

func (p *project) coverage(name string, accept func(string) bool) DocCoverage {
	accepted := func(target string) []string {
		var docs []string
		for _, doc := range p.linked[target] {
			if accept == nil || accept(doc) {
				docs = append(docs, doc)
			}
		}
		return docs
	}
	if docs := accepted(name); docs != nil {
		return DocCoverage{"file", docs}
	}
	dir := path.Dir(name)
	docs := accepted(dir)
	for target := range p.linked {
		if path.Dir(target) == dir && p.Files[target] != nil {
			docs = append(docs, accepted(target)...)
		}
	}
	for ; docs == nil && dir != "."; dir = path.Dir(dir) {
		docs = accepted(dir)
	}
	if docs == nil {
		return DocCoverage{Via: "none"}
	}
	return DocCoverage{"directory", sorted(docs)}
}

// view refreshes the index and reads it in one transaction. The scan is committed whatever use finds.
func (i *Index) view(ctx context.Context, use func(*sql.Tx, *project)) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	tx, err := i.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	p, err := i.refresh(ctx, tx)
	if err != nil {
		return err
	}
	use(tx, p)
	if err := tx.Commit(); err != nil {
		return err
	}
	// Space left by replaced and deleted facts; the answer does not depend on it.
	_ = storage.Compact(ctx, i.db)
	return nil
}
