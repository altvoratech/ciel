package policy

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestPermissionGate(t *testing.T) {
	c := repo(t)
	c.Command = "rm -r draft"
	if got := Evaluate(context.Background(), c); len(got) != 0 {
		t.Fatal(got)
	}
	c.PermissionGate = true
	for _, command := range []string{"rm -r draft", "rm -fr draft", "rm --recursive draft", "bash -c 'rm -R draft'", "chmod 0777 draft", "chown 777:777 draft"} {
		c.Command = command
		found := false
		for _, f := range Evaluate(context.Background(), c) {
			if f.Rule == "permission-gate" && f.Outcome == Ask {
				found = true
			}
		}
		if !found {
			t.Errorf("missing approval: %s", command)
		}
	}
	c.Command = "sudo true"
	if got := Evaluate(context.Background(), c); len(got) == 0 || got[0].Outcome != Deny {
		t.Fatal(got)
	}
	c.Command = "echo 'rm -rf draft'; chmod 644 draft"
	if got := Evaluate(context.Background(), c); len(got) != 0 {
		t.Fatal(got)
	}
}

func TestDelegatedProject(t *testing.T) {
	parent, other := repo(t), repo(t)
	parent.ProjectCwd, parent.Cwd = parent.Cwd, other.Cwd
	parent.Tool, parent.Path = "write", "new.txt"
	if got := Evaluate(context.Background(), parent); len(got) == 0 || got[0].Rule != "fora-do-projeto" {
		t.Fatal(got)
	}
	parent.Root = other.Cwd
	if got := Evaluate(context.Background(), parent); len(got) == 0 || got[0].Outcome != Deny {
		t.Fatal(got)
	}
}

func TestProtectedPaths(t *testing.T) {
	c := repo(t)
	must(t, os.Symlink(".git", filepath.Join(c.Cwd, "alias")))
	must(t, os.Symlink(".env.local", filepath.Join(c.Cwd, "link")))
	for _, tool := range []string{"write", "edit"} {
		c.Tool = tool
		c.ProtectedPaths = true
		for _, name := range []string{".env", "src/.env.test", ".git/config", "app/node_modules/a", "alias/new", "link"} {
			c.Path = name
			if got := Evaluate(context.Background(), c); len(got) == 0 || got[0].Outcome != Deny || got[0].Rule != "protected-paths" {
				t.Errorf("%s %s: %v", tool, name, got)
			}
		}
		c.Path = ".gitignore"
		if got := Evaluate(context.Background(), c); len(got) != 0 {
			t.Fatal(got)
		}
		c.ProtectedPaths = false
		c.Path = ".env"
		if got := Evaluate(context.Background(), c); len(got) != 0 {
			t.Fatal(got)
		}
	}
}
