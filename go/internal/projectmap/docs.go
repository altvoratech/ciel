package projectmap

import (
	"maps"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
)

// Bump docParser when document facts change meaning, so cached files are parsed again.
const docParser = 2

var (
	inlineCode  = regexp.MustCompile("``[^\n]*?``|`[^`\n]*`")
	htmlComment = regexp.MustCompile(`(?s)<!--.*?-->`)
	listItem    = regexp.MustCompile(`^\s*(?:[-*+]|\d+[.)])\s`)
	indented    = regexp.MustCompile(`^(?: {4}| {0,3}\t)`)
	// <...>, or a target without spaces that may hold one level of parentheses; then an optional title.
	markdownLink = regexp.MustCompile(`\[[^\]]*\]\(\s*(<[^>]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`)
	htmlLink     = regexp.MustCompile(`(?:href|src)="([^"]+)"`)
	lineSuffix   = regexp.MustCompile(`:\d+(?:-\d+)?$`)
	externalLink = regexp.MustCompile(`(?i)^(?:[a-z][a-z0-9+.-]*:|//)`)
)

// MarkdownLinks returns the local targets of a document's links as written, decoded and without anchors. It skips
// code, comments and external addresses.
func MarkdownLinks(b []byte) []string {
	var text strings.Builder
	fence := ""
	// Four spaces start a code block only after a blank line, and inside a list they continue the item instead.
	blank, code, list := true, false, false
	for line := range strings.Lines(string(b)) {
		start := strings.TrimSpace(line)
		if marker := start[:min(3, len(start))]; marker == "```" || marker == "~~~" {
			if fence == "" {
				fence = marker
			} else if fence == marker {
				fence = ""
			}
			blank, code = false, false
			continue
		}
		if fence != "" {
			continue
		}
		if start == "" {
			blank = true
			text.WriteString(line)
			continue
		}
		if listItem.MatchString(line) && (list || !indented.MatchString(line)) {
			list = true
		} else if blank && strings.TrimLeft(line, " \t") == line {
			list = false
		}
		code = indented.MatchString(line) && !list && (blank || code)
		blank = false
		if !code {
			text.WriteString(inlineCode.ReplaceAllString(line, ""))
		}
	}
	visible := htmlComment.ReplaceAllString(text.String(), "")
	var links []string
	for _, pattern := range []*regexp.Regexp{markdownLink, htmlLink} {
		for _, match := range pattern.FindAllStringSubmatch(visible, -1) {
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

// cite records the files and folders that a document links to. Links between documents say nothing about code, and a
// link to the root would cover everything. This stays apart from UsedBy: a citation is not a consumer.
func cite(linked map[string][]string, doc string, links []string) {
	for _, link := range links {
		target := LinkTarget(doc, link)
		if ext := path.Ext(target); ext == ".md" || ext == ".mdx" || target == "." || strings.HasPrefix(target, "..") {
			continue
		}
		if !slices.Contains(linked[target], doc) {
			linked[target] = append(linked[target], doc)
		}
	}
}

// DocCoverage names the documents to review when a path changes. Via is "file" for a document that links the path,
// "directory" for one that links its folder, a file beside it or the nearest linked folder above, and "none".
type DocCoverage struct {
	Via  string
	Docs []string
}

// Cover finds the documents that cover each path, which may no longer exist. It needs only the file names and the
// documents of one tree, so it answers for any commit without an index.
func Cover(files []string, docs map[string][]byte, paths []string) map[string]DocCoverage {
	p := project{Files: make(map[string]*file, len(files)), linked: map[string][]string{}}
	for _, name := range files {
		p.Files[name] = &file{Path: name}
	}
	for _, doc := range slices.Sorted(maps.Keys(docs)) {
		cite(p.linked, doc, MarkdownLinks(docs[doc]))
	}
	result := make(map[string]DocCoverage, len(paths))
	for _, name := range paths {
		result[name] = p.coverage(name)
	}
	return result
}

func (p *project) coverage(name string) DocCoverage {
	if docs := p.linked[name]; docs != nil {
		return DocCoverage{"file", docs}
	}
	dir := path.Dir(name)
	docs := slices.Clone(p.linked[dir])
	for target, citing := range p.linked {
		if path.Dir(target) == dir && p.Files[target] != nil {
			docs = append(docs, citing...)
		}
	}
	for ; docs == nil && dir != "."; dir = path.Dir(dir) {
		docs = slices.Clone(p.linked[dir])
	}
	if docs == nil {
		return DocCoverage{Via: "none"}
	}
	return DocCoverage{"directory", sorted(docs)}
}
