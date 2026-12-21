package projectmap

import (
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
)

func TestMarkdownLinks(t *testing.T) {
	text := "[a](../x/gate.go#L3) [b](<with space.go>) [c](p%C3%A9.go \"title\") [d](run(1).go) [e](main.go:12-14)\n" +
		"[site](https://example.com/x.go) [mail](mailto:a@b.c) [anchor](#top) [cdn](//example.com/x.go) `[code](no.go)`\n" +
		"```go\n[fenced](no.go)\n~~~\n[still fenced](no.go)\n```\n<a href=\"guide.md\">g</a> ![i](logo.png)\n"
	want := []string{"../x/gate.go", "with space.go", "pé.go", "run(1).go", "main.go", "logo.png", "guide.md"}
	if got := MarkdownLinks([]byte(text)); !slices.Equal(got, want) {
		t.Fatalf("%q", got)
	}
}

func docsProject(t *testing.T) config.Project {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	for name, body := range map[string]string{
		"docs/a.md":            "[g](../internal/x/gate.go) [m](../m.ts) [root](../) [out](../../other.go)",
		"docs/folder.md":       "[y](../internal/y) [doc](a.md)",
		"plan/old.md":          "[o](../internal/x/other.go)",
		"internal/x/gate.go":   "package x",
		"internal/x/other.go":  "package x",
		"internal/y/sub/y.go":  "package sub",
		"internal/z/z.go":      "package z",
		"m.ts":                 "export const M = 1",
		"internal/x/README.md": "",
	} {
		put(t, p.CWD, name, body)
	}
	return p
}

func TestMarkdownLinksSkipExamples(t *testing.T) {
	for name, tc := range map[string]struct {
		text string
		want []string
	}{
		"indented code":         {"text\n\n    [x](no.md)\n\n\t[y](no.md)\n\n[ok](a.md)\n", []string{"a.md"}},
		"wrapped paragraph":     {"text\n    [ok](a.md)\n", []string{"a.md"}},
		"list continuation":     {"- item\n\n    [ok](a.md)\n\n1. item\n\n    - [ok](b.md)\n", []string{"a.md", "b.md"}},
		"code after a list":     {"- item\n\ntext\n\n    [x](no.md)\n", nil},
		"double backticks":      {"`` [x](no.md) ` `` [ok](a.md)\n", []string{"a.md"}},
		"label with code":       {"[`a` and ``b``](a.md)\n", []string{"a.md"}},
		"comment":               {"<!-- [x](no.md)\n[y](no.md) --> [ok](a.md)\n", []string{"a.md"}},
		"comment mark in code":  {"`<!--` [ok](a.md)\n\n[ok](b.md) `-->`\n", []string{"a.md", "b.md"}},
		"comment mark in fence": {"```\n<!--\n```\n[ok](a.md)\n", []string{"a.md"}},
	} {
		t.Run(name, func(t *testing.T) {
			if got := MarkdownLinks([]byte(tc.text)); !slices.Equal(got, tc.want) {
				t.Fatalf("%q", got)
			}
		})
	}
}

func TestCover(t *testing.T) {
	files := []string{"docs/a.md", "docs/folder.md", "internal/x/gate.go", "internal/x/other.go", "internal/y/sub/y.go", "internal/z/z.go", "m.ts"}
	docs := map[string][]byte{
		"docs/a.md":      []byte("[g](../internal/x/gate.go) [m](../m.ts) [root](../) [out](../../other.go)"),
		"docs/folder.md": []byte("[y](../internal/y) [doc](a.md)"),
	}
	want := map[string]DocCoverage{
		"internal/x/gate.go":    {"file", []string{"docs/a.md"}},
		"internal/x/other.go":   {"directory", []string{"docs/a.md"}},
		"internal/x/deleted.go": {"directory", []string{"docs/a.md"}},
		"internal/y/sub/y.go":   {"directory", []string{"docs/folder.md"}},
		"internal/z/z.go":       {"none", nil},
	}
	if got := Cover(files, docs, slices.Collect(maps.Keys(want))); !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func TestDocsQueryStaysOutOfTheImportGraph(t *testing.T) {
	i := openTest(t, docsProject(t))
	res := run(t, i, Query{Action: "docs", Path: "internal/x/deleted.go"})
	if len(res.Items) != 2 || string(res.Items[0]) != `{"path":"docs/a.md","via":"directory"}` {
		t.Fatalf("%s", res.Items)
	}
	if res := run(t, i, Query{Action: "inspect", Path: "internal/x/gate.go"}); !slices.ContainsFunc(res.Items, func(raw json.RawMessage) bool {
		return string(raw) == `{"documentedBy":"docs/a.md"}`
	}) {
		t.Fatalf("%s", res.Items)
	}
	if res := run(t, i, Query{Action: "orphans"}); len(res.Items) != 1 || string(res.Items[0]) != `"m.ts"` {
		t.Fatalf("%s", res.Items)
	}
	if res := run(t, i, Query{Action: "impact", Path: "m.ts"}); res.Count != 0 {
		t.Fatalf("%s", res.Items)
	}
	if _, err := i.Run(t.Context(), Query{Action: "docs"}); err == nil {
		t.Fatal("docs without a path must fail")
	}
}

func TestDocsReparseDoesNotInventChanges(t *testing.T) {
	p := docsProject(t)
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	// Facts saved before documents had links, with the original digests.
	if _, err := i.db.Exec(`UPDATE facts_v1 SET data = '{"Lines":1}' WHERE path LIKE '%.md'`); err != nil {
		t.Fatal(err)
	}
	put(t, p.CWD, "new.txt", "new")
	reopened := openTest(t, p)
	diff := run(t, reopened, Query{Action: "diff"})
	var added change
	if len(diff.Items) != 1 || json.Unmarshal(diff.Items[0], &added) != nil || added != (change{"new.txt", "added"}) {
		t.Fatalf("%s", diff.Items)
	}
	if res := run(t, reopened, Query{Action: "docs", Path: "internal/x/gate.go"}); len(res.Items) != 1 || string(res.Items[0]) != `{"path":"docs/a.md","via":"file"}` {
		t.Fatalf("%s", res.Items)
	}
}
