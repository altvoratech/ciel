package projectmap

import (
	"encoding/json"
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

func TestDocsCoverCode(t *testing.T) {
	i := openTest(t, docsProject(t))
	living := func(doc string) bool { return doc != "plan/old.md" }
	got, err := i.Docs(t.Context(), []string{"internal/x/gate.go", "internal/x/other.go", "internal/x/deleted.go", "internal/y/sub/y.go", "internal/z/z.go"}, living)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]DocCoverage{
		"internal/x/gate.go":    {"file", []string{"docs/a.md"}},
		"internal/x/other.go":   {"directory", []string{"docs/a.md"}},
		"internal/x/deleted.go": {"directory", []string{"docs/a.md"}},
		"internal/y/sub/y.go":   {"directory", []string{"docs/folder.md"}},
		"internal/z/z.go":       {"none", nil},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	all, err := i.Docs(t.Context(), []string{"internal/x/other.go"}, nil)
	if err != nil || !reflect.DeepEqual(all["internal/x/other.go"], DocCoverage{"file", []string{"plan/old.md"}}) {
		t.Fatal(all, err)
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
	if got, err := reopened.Docs(t.Context(), []string{"internal/x/gate.go"}, nil); err != nil || got["internal/x/gate.go"].Via != "file" {
		t.Fatal(got, err)
	}
}
