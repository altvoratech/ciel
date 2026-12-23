package docguard

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestWorkspaceChecksRootDocumentsMissingFromInventory(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"session-1.html", "digest-1.md", "visible.md", ".env.md"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("[private](gone.md)"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	visible := func(name string) bool { return name != ".env.md" }
	got, err := Workspace(t.Context(), dir, []string{"visible.md"}, nil, visible)
	if want := []string{"digest-1.md", "session-1.html", "visible.md"}; err != nil || len(got) != len(want) || !slices.Equal(paths(got, true), want) {
		t.Fatalf("%+v %v", got, err)
	}
	outside := t.TempDir()
	for _, f := range got {
		if err := os.Rename(filepath.Join(dir, f.Path), filepath.Join(outside, f.Path)); err != nil {
			t.Fatal(err)
		}
	}
	got, err = Workspace(t.Context(), dir, nil, nil, visible)
	if err != nil || len(got) != 0 {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestWorkspace(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, ".ciel"), 0700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"README.md": "[guide](.ciel/guide.md) [moved](go/x.go)", ".ciel/guide.md": "[gone](gone.md)"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	names := []string{"README.md", "go/x.go", "rust/x.rs", "notes.md", "scratch/ref.go", "packages/x.rs"}
	tracked := []string{"README.md", ".ciel/guide.md", "cmd/x.go"}
	got, err := Workspace(t.Context(), dir, names, tracked, nil)
	if err != nil || len(got) != 4 || !got[0].Block || got[0].Path != "notes.md" ||
		!got[1].Block || got[1].Path != "scratch" || got[2].Rule != "limite" || got[3].Path != ".ciel/guide.md" {
		t.Fatalf("%+v %v", got, err)
	}
	got, err = Workspace(t.Context(), dir, names, tracked, func(name string) bool { return name != ".ciel/guide.md" })
	if err != nil || len(got) != 3 {
		t.Fatalf("%+v %v", got, err)
	}
}
