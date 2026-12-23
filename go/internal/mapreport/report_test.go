package mapreport

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/projectmap"
)

func TestChanges(t *testing.T) {
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = p.CWD
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v", b, err)
		}
	}
	put := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(p.CWD, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run("init", "-q")
	put("old name.ts", "export const x=1")
	run("add", "--", "old name.ts")
	names := []string{"old name.ts", ".env"}
	i, err := projectmap.Open(t.Context(), p, func(context.Context) ([]string, uint64, error) { return names, 0, nil })
	if err != nil {
		t.Fatal(err)
	}
	defer i.Close()
	check := func(action string, want ...change) {
		t.Helper()
		raw, err := Run(t.Context(), i, projectmap.Query{Action: action})
		if err != nil {
			t.Fatal(err)
		}
		var result struct{ Items []change }
		if json.Unmarshal(raw, &result) != nil || len(result.Items) != len(want) {
			t.Fatalf("%s: %s", action, raw)
		}
		for j, c := range want {
			if result.Items[j] != c {
				t.Fatalf("%s: %s", action, raw)
			}
		}
	}
	check("changes", change{"staged", "added", "old name.ts", ""})
	run("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base")
	run("mv", "old name.ts", "stage.ts")
	if err := os.Rename(filepath.Join(p.CWD, "stage.ts"), filepath.Join(p.CWD, "disk.ts")); err != nil {
		t.Fatal(err)
	}
	names = []string{"disk.ts"}
	moved := change{"staged", "moved", "stage.ts", "old name.ts"}
	check("migration", moved, change{"workspace", "moved", "disk.ts", "stage.ts"})
	put("copy.ts", "export const x=1")
	names = append(names, "copy.ts")
	check("migration", moved)
	check("changes", moved, change{"workspace", "added", "copy.ts", ""}, change{"workspace", "added", "disk.ts", ""}, change{"workspace", "deleted", "stage.ts", ""})
}
