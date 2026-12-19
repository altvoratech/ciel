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
	for _, command := range []string{"rm -r draft", "rm -fr draft", "rm --recursive draft", "bash -c 'rm -R draft'",
		"chmod 777 x", "chmod 0777 x", "chmod a+rwx x", "chmod o+w x", "chmod +w x", "chmod a=rwx x", "chmod -R go+w,u-x x",
		"install -m 777 a b", "install --mode=0777 a b", "mkdir -m 777 d", "mkdir -m a+rwx d"} {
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
	for _, command := range []string{"chmod 644 a777.txt", "chown 1777:1777 f", "chown 777:777 f", "chmod u+w x", "chmod g+w x", "chmod a-w x",
		"install -m 755 a b", "mkdir -m 750 d"} {
		c.Command = command
		for _, f := range Evaluate(context.Background(), c) {
			if f.Rule == "permission-gate" {
				t.Errorf("unexpected approval: %s", command)
			}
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

// A refusal recorded in the parent's project must match the same command from a delegated cwd.
func TestDelegatedDecisionKey(t *testing.T) {
	parent, a, b := repo(t), repo(t), repo(t)
	call := parent
	call.ProjectCwd, call.Tool, call.ProtectedPaths = parent.Cwd, "write", true
	call.Path = filepath.Join(parent.Cwd, ".env")
	call.Cwd = a.Cwd
	first := Evaluate(context.Background(), call)
	call.Cwd = b.Cwd
	second := Evaluate(context.Background(), call)
	if len(first) == 0 || len(second) == 0 || first[0].Rule != "protected-paths" || first[0].ID != second[0].ID {
		t.Fatal(first, second)
	}
	call.ProjectCwd = ""
	if third := Evaluate(context.Background(), call); len(third) == 0 || third[0].ID == first[0].ID {
		t.Fatal(third)
	}
}

func TestProtectedPaths(t *testing.T) {
	c := repo(t)
	must(t, os.Symlink(".git", filepath.Join(c.Cwd, "alias")))
	must(t, os.Symlink(".env.local", filepath.Join(c.Cwd, "link")))
	for _, tool := range []string{"write", "edit"} {
		c.Tool = tool
		c.ProtectedPaths = true
		for _, name := range []string{".env", ".envrc", ".ENV", "prod.env", "config/secrets.ENV", "src/.env.test", "app.env.local", "config.env.json", ".git/config", "app/node_modules/a", "alias/new", "link"} {
			c.Path = name
			if got := Evaluate(context.Background(), c); len(got) == 0 || got[0].Outcome != Deny || got[0].Rule != "protected-paths" {
				t.Errorf("%s %s: %v", tool, name, got)
			}
		}
		for _, name := range []string{".gitignore", "foo.envelope.ts", ".env.example", ".env.sample", ".env.template", "app.env.sample", "environment.ts", "src/.environment", "config.env.ts", "load.env.js", "env/bin/python"} {
			c.Path = name
			if got := Evaluate(context.Background(), c); len(got) != 0 {
				t.Errorf("%s %s: %v", tool, name, got)
			}
		}
		c.ProtectedPaths = false
		c.Path = ".env"
		if got := Evaluate(context.Background(), c); len(got) != 0 {
			t.Fatal(got)
		}
	}
}

func TestProtectedPathsEverywhere(t *testing.T) {
	c := repo(t)
	c.ProtectedPaths = true
	for _, command := range []string{"echo x > .env", "echo x >> sub/.env.local", "cp a .git/config", "mv a node_modules/x",
		"sed -i s/a/b/ .env.local", "tee .ENV", "bash -c 'echo x > .envrc'", "rm .env", "rm -r node_modules"} {
		c.Tool, c.Command = "bash", command
		if got := Evaluate(context.Background(), c); len(got) == 0 || got[0].Outcome != Deny || got[0].Rule != "protected-paths" {
			t.Errorf("%s: %v", command, got)
		}
		c.ProtectedPaths = false
		for _, f := range Evaluate(context.Background(), c) {
			if f.Rule == "protected-paths" {
				t.Errorf("gate off: %s: %v", command, f)
			}
		}
		c.ProtectedPaths = true
	}
	for _, command := range []string{"echo x > foo.envelope.ts", "cp a .env.example", "tee environment.ts"} {
		c.Command = command
		if got := Evaluate(context.Background(), c); len(got) != 0 {
			t.Errorf("%s: %v", command, got)
		}
	}
	for _, tool := range []string{"mcp__fs__write_file", "mcp__fs__edit-file", "mcp__fs__delete_file"} {
		c.Tool, c.Command, c.Path = tool, "", ".env"
		if got := Evaluate(context.Background(), c); len(got) == 0 || got[0].Outcome != Deny || got[0].Rule != "protected-paths" {
			t.Errorf("%s: %v", tool, got)
		}
		c.Path = ".env.example"
		for _, f := range Evaluate(context.Background(), c) {
			if f.Rule == "protected-paths" {
				t.Errorf("%s: %v", tool, f)
			}
		}
	}
}
