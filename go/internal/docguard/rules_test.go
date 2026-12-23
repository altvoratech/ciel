package docguard

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func paths(findings []Finding, block bool) []string {
	var names []string
	for _, f := range findings {
		if f.Block == block {
			names = append(names, f.Path)
		}
	}
	return names
}

func TestRootAcceptsOnlyListedNames(t *testing.T) {
	index := []string{"AGENTS.md", "README.md", "go/go.mod", "rust/Cargo.toml", "mise.toml", "mise.lock", "docs/uso.md", "go/internal/x/x.go", ".husky/pre-commit"}
	if got := Root(index); got != nil {
		t.Fatalf("%+v", got)
	}
	got := Root(append(index, "NOTES.md", "digest-1.html", "tools/a.go", "tools/b.go"))
	if want := []string{"NOTES.md", "digest-1.html", "tools"}; !slices.Equal(paths(got, true), want) {
		t.Fatalf("%+v", got)
	}
}

func TestLooseDocumentsBlockOnce(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"README.md", "notes.md", "digest-1.html", "data.json", "staged.md"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "folder.md"), 0700); err != nil {
		t.Fatal(err)
	}
	got, err := Loose(dir, []string{"staged.md"}, nil)
	if want := []string{"digest-1.html", "notes.md"}; err != nil || len(got) != len(want) || !slices.Equal(paths(got, true), want) {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestLinksUseTheIndex(t *testing.T) {
	files := map[string]string{
		"README.md":              "[ok](docs/a%20b%20ç.md) [folder](go/internal/x/) <a href=\"LICENSE\">l</a>",
		"docs/a b ç.md":          "[code](../go/internal/x/x.go#L1) [gone](missing.md) [out](../../elsewhere.md)",
		"packages/ai/README.md":  "[old](gone.md)",
		"go/internal/x/x.go":     "",
		"LICENSE":                "",
		".ciel/skills/github.md": "[up](../../README.md)",
	}
	var index []string
	for name := range files {
		index = append(index, name)
	}
	slices.Sort(index)
	got, err := Links(index, func(names []string) (map[string][]byte, error) {
		texts := map[string][]byte{}
		for _, name := range names {
			texts[name] = []byte(files[name])
		}
		return texts, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Path != "docs/a b ç.md" || !got[0].Block || !strings.Contains(got[0].Message, "missing.md") || !strings.Contains(got[1].Message, "elsewhere.md") {
		t.Fatalf("%+v", got)
	}
	if _, err := Links(index, func([]string) (map[string][]byte, error) { return nil, errors.New("unreadable") }); err == nil {
		t.Fatal("a document that cannot be read must stop the check")
	}
}

// Fake credentials are joined here so that no scanner finds them in this file.
var (
	fakeGoogle  = "AI" + "za" + strings.Repeat("x", 35)
	fakeSK      = "s" + "k-" + strings.Repeat("a", 24)
	fakePrivate = "-----BEGIN RSA " + "PRIVATE KEY-----"
	fakeURL     = "postgres" + "://user:secret@host/db"
)

func fileDiff(name string, lines ...string) string {
	return "diff --git a/" + name + " b/" + name + "\nindex 1..2 100644\n--- a/" + name + "\n+++ b/" + name + "\n@@ -3 +3," +
		string(rune('0'+len(lines))) + " @@ func x()\n-" + fakeSK + "\n+" + strings.Join(lines, "\n+") + "\n"
}

func TestSecretsInAddedLines(t *testing.T) {
	for name, tc := range map[string]struct {
		diff  string
		block []string
		warn  []string
	}{
		"only removed":  {fileDiff("a.go", "clean"), nil, nil},
		"google":        {fileDiff("a b ç.go", "x", fakeGoogle), []string{"a b ç.go"}, nil},
		"sk":            {fileDiff("a.go", fakeSK), []string{"a.go"}, nil},
		"private key":   {fileDiff("a.go", fakePrivate), []string{"a.go"}, nil},
		"database url":  {fileDiff("a.md", fakeURL), nil, []string{"a.md"}},
		"allowed line":  {fileDiff("a.go", fakeSK+" // gitleaks:allow"), nil, nil},
		"lockfile":      {fileDiff("package-lock.json", fakeSK), nil, nil},
		"fake header":   {fileDiff("a.go", "++ b/package-lock.json", fakeSK), []string{"a.go"}, nil},
		"second file":   {fileDiff("a.go", "clean") + fileDiff("b.go", fakeSK), []string{"b.go"}, nil},
		"empty .env":    {"diff --git a/.env b/.env\nnew file mode 100644\nindex 0..1\n", []string{".env"}, nil},
		"example env":   {fileDiff(".env.example", "KEY="), nil, nil},
		"env variant":   {fileDiff("web/.env.local", "KEY="), []string{"web/.env.local"}, nil},
		"service":       {fileDiff("service-account-prod.json", "{}"), []string{"service-account-prod.json"}, nil},
		"renamed":       {"diff --git a/x.txt b/server.pem\nsimilarity index 100%\nrename from x.txt\nrename to server.pem\n", []string{"server.pem"}, nil},
		"removed .env":  {"diff --git a/.env b/.env\ndeleted file mode 100644\nindex 1..0\n--- a/.env\n+++ /dev/null\n@@ -1 +0,0 @@\n-KEY=1\n", nil, nil},
		"quoted name":   {"diff --git \"a/x\\ty.pem\" \"b/x\\ty.pem\"\nnew file mode 100644\n", []string{"x\ty.pem"}, nil},
		"no final line": {fileDiff("a.go", "clean") + "\\ No newline at end of file\n" + fileDiff("b.go", fakeSK), []string{"b.go"}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			got := Secrets([]byte(tc.diff))
			if !slices.Equal(paths(got, true), tc.block) || !slices.Equal(paths(got, false), tc.warn) {
				t.Fatalf("%+v", got)
			}
			for _, f := range got {
				for _, secret := range []string{fakeGoogle, fakeSK, fakePrivate, fakeURL} {
					if strings.Contains(f.Message, secret) {
						t.Fatal("the message shows the secret")
					}
				}
			}
		})
	}
}
