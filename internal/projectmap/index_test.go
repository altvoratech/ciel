package projectmap

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
)

func put(t *testing.T, root, name, body string) {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
}

func openTest(t *testing.T, p config.Project) *Index {
	t.Helper()
	i, err := Open(t.Context(), p, func(context.Context) ([]string, uint64, error) {
		var names []string
		err := fs.WalkDir(os.DirFS(p.CWD), ".", func(name string, entry fs.DirEntry, err error) error {
			if err == nil && !entry.IsDir() {
				names = append(names, name)
			}
			return err
		})
		return names, 1, err
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(i.Close)
	return i
}

func run(t *testing.T, i *Index, q Query) response {
	t.Helper()
	raw, err := i.Run(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	var res response
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatal(err)
	}
	return res
}

func TestStaticMap(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	for name, body := range map[string]string{
		"package.json":            `{"workspaces":["packages/*"]}`,
		"packages/a/package.json": `{"name":"@x/a","dependencies":{"@x/b":"*"}}`,
		"packages/b/package.json": `{"name":"@x/b","exports":{".":{"types":"./index.ts"}}}`,
		"packages/a/app.ts":       `import "@x/b"; import "./lazy.js"; import "./missing"; import "react";`,
		"packages/a/lazy.ts":      `export { Answer } from "@x/b";`,
		"packages/b/index.ts":     `export const Answer = 42; import "../../cycle";`,
		"cycle.js":                `require("./packages/a/app");`,
		"main.go":                 "package main\nimport \"demo/lib\"\n//go:embed note.txt\nvar Note string",
		"go.mod":                  "module demo", "lib/x.go": "package lib\nconst Answer = 42", "note.txt": "hello",
		"py/main.py": "from . import utils", "py/utils.py": "def hello(): pass",
		"page.astro": "---\nimport './cycle.js'\n---", "guide.mdx": "import './cycle.js'",
		"unused.ts": "export const X=0", "binary.ts": "\x00", ".env.local": "private", "node_modules/test.ts": "ignored",
	} {
		put(t, p.CWD, name, body)
	}
	i := openTest(t, p)
	res := run(t, i, Query{Action: "overview", Limit: 1})
	if res.Next != 1 || res.Totals.Files != 17 || res.Totals.Unresolved != 1 || res.Totals.ImportsResolved != 9 || res.Totals.ImportsMissing != 1 {
		t.Fatalf("%+v", res)
	}
	for name, want := range map[string][]string{
		"packages/a/app.ts": {"packages/a/lazy.ts", "packages/b/index.ts"},
		"main.go":           {"lib/x.go", "note.txt"}, "py/main.py": {"py/utils.py"},
		"page.astro": {"cycle.js"}, "guide.mdx": {"cycle.js"},
	} {
		if got := i.last.Files[name].Imports; !slices.Equal(got, want) {
			t.Errorf("%s: %v", name, got)
		}
	}
	for _, tc := range []struct {
		q     Query
		count int
	}{
		{Query{Action: "impact", Path: "packages/b/index.ts", All: true}, 5},
		{Query{Action: "trace", Path: "cycle.js", To: "packages/b/index.ts"}, 3},
		{Query{Action: "symbols", Query: "answer"}, 3},
		{Query{Action: "files", Path: "py", Offset: 1}, 2},
		{Query{Action: "orphans", Query: "unused"}, 1},
		{Query{Action: "deps", Path: "@x/a", All: true}, 1},
		{Query{Action: "inspect", Path: "@x/a"}, 2},
		{Query{Action: "inspect", Path: "binary.ts"}, 1},
	} {
		if got := run(t, i, tc.q); got.Count != tc.count {
			t.Errorf("%+v: %+v", tc.q, got)
		}
	}
}

func TestRefreshMatchesFreshIndex(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	write := func(name, body string) { put(t, p.CWD, name, body) }
	write("tsconfig.json", `{"compilerOptions":{"paths":{"@/*":["src/*"]}}}`)
	write("src/a.ts", "export const One = 1")
	write("app.ts", `import "@/a"; import "./generated.ts"`)
	write("build.ts", `fs.writeFileSync(path.join(__dirname, "generated.ts"), "data")`)
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	if !slices.Equal(i.last.Files["app.ts"].Imports, []string{"build.ts", "src/a.ts"}) {
		t.Fatal(i.last.Files["app.ts"])
	}
	for _, step := range []func(){
		func() { write("src/a.ts", "export const Two = 2") },
		func() { write("generated.ts", "export default 1") },
		func() {
			if err := os.Rename(filepath.Join(p.CWD, "src/a.ts"), filepath.Join(p.CWD, "src/b.ts")); err != nil {
				t.Fatal(err)
			}
		},
		func() { write("tsconfig.json", `{"compilerOptions":{"paths":{"@/a":["src/b.ts"]}}}`) },
		func() {
			if err := os.Remove(filepath.Join(p.CWD, "generated.ts")); err != nil {
				t.Fatal(err)
			}
		},
		func() { write("package.json", `{"name":"demo","main":"app.ts"}`) },
	} {
		step()
		if run(t, i, Query{Action: "diff"}).Count == 0 {
			t.Fatal("missing change")
		}
		fresh := openTest(t, config.Project{CWD: p.CWD, Profile: t.TempDir()})
		run(t, fresh, Query{Action: "overview"})
		if !reflect.DeepEqual(i.last, fresh.last) {
			t.Fatal("incremental graph differs from full scan")
		}
	}
}

func TestRollbackIsolationAndConcurrentReaders(t *testing.T) {
	p := config.Project{CWD: t.TempDir()}
	p.Profile = filepath.Join(p.CWD, "private")
	put(t, p.CWD, "private/auth.json", "secret")
	put(t, p.CWD, "main.go", "package main")
	i := openTest(t, p)
	if got := run(t, i, Query{Action: "files"}); got.Count != 1 {
		t.Fatal(got)
	}
	put(t, p.CWD, "package.json", "{")
	if _, err := i.Run(t.Context(), Query{Action: "overview"}); err == nil {
		t.Fatal("accepted invalid root")
	}
	put(t, p.CWD, "package.json", "{}")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := i.Run(ctx, Query{Action: "files"}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	j := openTest(t, p)
	var wg sync.WaitGroup
	for _, reader := range []*Index{i, j, i, j} {
		wg.Go(func() {
			if _, err := reader.Run(t.Context(), Query{Action: "overview"}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if got := run(t, i, Query{Action: "history"}); got.Count != 2 {
		t.Fatal(got)
	}
	if got := run(t, j, Query{Action: "diff"}); got.Count != 1 || string(got.Items[0]) != `{"path":"package.json","kind":"added"}` {
		t.Fatal(got)
	}
}

func TestAssetsAreListedWithoutReading(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "packages/a/package.json", `{"name":"a"}`)
	put(t, p.CWD, "package.json", `{"workspaces":["packages/*"]}`)
	put(t, p.CWD, "packages/a/index.ts", "export const A = 1\n")
	put(t, p.CWD, "packages/a/logo.png", "png")
	put(t, p.CWD, "package-lock.json", "{}")
	put(t, p.CWD, "test/fixtures/large.jsonl", strings.Repeat("{}\n", dataLimit))
	// Unreadable: indexing must not open it.
	if err := os.Chmod(filepath.Join(p.CWD, "packages/a/logo.png"), 0); err != nil {
		t.Fatal(err)
	}
	i := openTest(t, p)
	res := run(t, i, Query{Action: "overview"})
	if res.Totals == nil || res.Totals.Assets != 3 || res.Totals.Files != 3 || res.Totals.Lines != 3 {
		t.Fatalf("%+v %+v", res, res.Totals)
	}
	if got := string(res.Items[1]); got != `{"path":"packages/a","files":2,"lines":2,"assets":1}` {
		t.Fatal(got)
	}
	if i.last.Files["packages/a/logo.png"].Role != "asset" || len(i.last.Files["package-lock.json"].Signals) != 0 {
		t.Fatal(i.last.Files["packages/a/logo.png"], i.last.Files["package-lock.json"])
	}
	if got := run(t, i, Query{Action: "symbols", Query: "a"}); got.Totals != nil {
		t.Fatal("totals only belong to overview and inspect")
	}
	// A digest stored before assets existed is a format change, not a content change.
	if _, err := i.db.Exec(`UPDATE facts_v1 SET digest = 'sha' WHERE path = 'package-lock.json'`); err != nil {
		t.Fatal(err)
	}
	put(t, p.CWD, "README.md", "new")
	diff := run(t, openTest(t, p), Query{Action: "diff"})
	if diff.Count != 1 || string(diff.Items[0]) != `{"path":"README.md","kind":"added"}` {
		t.Fatal(diff)
	}
}

func TestLabCatalogAssets(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	const lab = "packages/coding-agent/lab/"
	put(t, p.CWD, "package.json", `{"workspaces":["packages/*"]}`)
	put(t, p.CWD, "packages/coding-agent/package.json", `{"name":"coding-agent"}`)
	put(t, p.CWD, lab+"catalog.ts", "export const catalog = 1\n")
	put(t, p.CWD, lab+"catalog/helper.ts", "export const helper = 1\n")
	put(t, p.CWD, lab+"catalog-backup/config.json", "{}")
	put(t, p.CWD, "packages/coding-agent/src/catalog/config.json", "{}")
	for _, size := range []int{dataLimit - 1, dataLimit, dataLimit + 1} {
		name := fmt.Sprintf("%d.json", size)
		body := "{}" + strings.Repeat(" ", size-2)
		put(t, p.CWD, lab+"catalog/"+name, body)
		put(t, p.CWD, lab+name, body)
	}
	i := openTest(t, p)
	res := run(t, i, Query{Action: "overview"})
	if res.Totals.Assets != 4 || res.Totals.AssetBytes != 4*dataLimit+1 || res.Totals.Files != 8 || res.Totals.Lines != 8 {
		t.Fatalf("unexpected totals: %+v", res.Totals)
	}
	if got := string(res.Items[1]); got != `{"path":"packages/coding-agent","files":7,"lines":7,"assets":4}` {
		t.Fatal(got)
	}
	for name, f := range i.last.Files {
		if strings.HasPrefix(name, lab+"catalog/") && strings.HasSuffix(name, ".json") && (f.Role != "asset" || f.Lines != 0) {
			t.Errorf("%s: %+v", name, f)
		}
	}
}

func TestHistoryKeepsCountsAndBoundedPaths(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "main.go", "package main")
	for n := range 250 {
		put(t, p.CWD, fmt.Sprintf("gen/f%03d.ts", n), strings.Repeat("export const X = 1\n", 200))
	}
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	if err := os.RemoveAll(filepath.Join(p.CWD, "gen")); err != nil {
		t.Fatal(err)
	}
	history := run(t, i, Query{Action: "history"})
	var latest map[string]any
	if json.Unmarshal(history.Items[0], &latest) != nil || latest["changes"] != 250.0 || latest["deleted"] != 250.0 {
		t.Fatal(history)
	}
	diff := run(t, i, Query{Action: "diff", Limit: 100, Offset: 200})
	if diff.Count != 201 || string(diff.Items[0]) != `{"omitted":50}` {
		t.Fatal(diff)
	}
	var pages, free int
	if i.db.QueryRow("PRAGMA page_count").Scan(&pages) != nil || i.db.QueryRow("PRAGMA freelist_count").Scan(&free) != nil || free*4 > pages {
		t.Fatal(pages, free)
	}
}

func TestLegacyVisitsBecomeBoundedSummaries(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "main.go", "package main")
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	changes := make([]change, 300)
	for n := range changes {
		changes[n] = change{fmt.Sprintf("old/f%03d.ts", n), "deleted"}
	}
	raw, _ := json.Marshal(changes)
	if _, err := i.db.Exec("INSERT INTO visits(digest, changes) VALUES('legacy', ?)", raw); err != nil {
		t.Fatal(err)
	}
	reopened := openTest(t, p)
	var stored string
	if err := reopened.db.QueryRow("SELECT changes FROM visits WHERE digest = 'legacy'").Scan(&stored); err != nil || !strings.HasPrefix(stored, `{"added":0,"modified":0,"deleted":300,`) {
		t.Fatal(err, stored[:min(len(stored), 80)])
	}
	history := run(t, reopened, Query{Action: "history"})
	found := false
	for _, item := range history.Items {
		var v map[string]any
		found = found || json.Unmarshal(item, &v) == nil && v["digest"] == "legacy" && v["deleted"] == 300.0
	}
	if !found {
		t.Fatal(history)
	}
}
