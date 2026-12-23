package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type repository struct {
	*testing.T
	dir string
}

func newRepository(t *testing.T) repository {
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, who := range []string{"AUTHOR", "COMMITTER"} {
		t.Setenv("GIT_"+who+"_NAME", "Test")
		t.Setenv("GIT_"+who+"_EMAIL", "test@example.com")
	}
	r := repository{t, t.TempDir()}
	r.git("init", "--quiet", "--initial-branch=main")
	r.put("README.md", "[guide](docs/a%20b%20ç.md)\n")
	r.put("docs/a b ç.md", "text\n")
	r.git("add", "--", ".")
	r.git("commit", "--quiet", "-m", "base")
	return r
}

func (r repository) git(args ...string) string {
	r.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = r.dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func (r repository) put(name, body string) {
	r.Helper()
	file := filepath.Join(r.dir, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		r.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(body), 0600); err != nil {
		r.Fatal(err)
	}
}

func (r repository) guard(stdin string, args ...string) (int, string) {
	var out bytes.Buffer
	code := run(r.Context(), r.dir, args, strings.NewReader(stdin), &out)
	return code, out.String()
}

func (r repository) expect(code int, text, stdin string, args ...string) {
	r.Helper()
	got, out := r.guard(stdin, args...)
	const notice = "[docguard] THE BLOCK WILL BE LIFTED ONCE ALL OUTSTANDING ISSUES ARE RESOLVED. DO NOT ATTEMPT TO BYPASS THE BLOCK.\n"
	if strings.Count(out, notice) != code || (code == 1 && !strings.HasSuffix(out, notice)) {
		r.Fatalf("unexpected blocking notice for exit %d:\n%s", code, out)
	}
	if got != code || !strings.Contains(out, text) {
		r.Fatalf("exit %d, want %d with %q:\n%s", got, code, text, out)
	}
}

func TestPreCommitReadsTheIndex(t *testing.T) {
	r := newRepository(t)
	r.expect(0, "", "", "pre-commit")
	// Links are checked in the index, not in the working copy.
	r.put("docs/a b ç.md", "[x](gone.md)")
	r.expect(0, "", "", "pre-commit")
	r.git("add", "--", "docs/a b ç.md")
	r.expect(1, "docs/a b ç.md", "", "pre-commit")
	r.git("restore", "--staged", "--", ".")
	r.put("notes.md", "text")
	r.expect(1, "BLOQUEADO (raiz) notes.md", "", "pre-commit")
	r.git("add", "--", "notes.md")
	r.expect(1, "BLOQUEADO (raiz) notes.md", "", "pre-commit")
}

func TestPreCommitBlocksIgnoredRootDocuments(t *testing.T) {
	r := newRepository(t)
	r.put(".gitignore", "/session-*.html\n/digest-*.md\n")
	r.git("add", "--", ".gitignore")
	for _, name := range []string{"session-1.html", "digest-1.md"} {
		r.put(name, "private")
		r.git("check-ignore", "--", name)
		r.expect(1, "BLOQUEADO (raiz) "+name, "", "pre-commit")
		if err := os.Rename(filepath.Join(r.dir, name), filepath.Join(t.TempDir(), name)); err != nil {
			t.Fatal(err)
		}
		r.expect(0, "", "", "pre-commit")
	}
}

func TestPreCommitFindsStagedSecrets(t *testing.T) {
	r := newRepository(t)
	// Local diff settings must not change what the guard reads.
	r.git("config", "diff.noprefix", "true")
	r.git("config", "color.ui", "always")
	r.put("docs/a b ç.md", "s"+"k-"+strings.Repeat("a", 30)+"\n")
	r.expect(0, "", "", "pre-commit")
	r.git("add", "--", ".")
	r.expect(1, "docs/a b ç.md", "", "pre-commit")
}

func TestFailuresBlock(t *testing.T) {
	r := newRepository(t)
	r.expect(1, "uso:", "", "unknown")
	outside := repository{t, t.TempDir()}
	outside.expect(1, "git", "", "pre-commit")
	t.Setenv("PATH", t.TempDir())
	r.expect(1, "git", "", "pre-commit")
}

func (r repository) message(text string) string {
	r.Helper()
	r.put(".git/COMMIT_EDITMSG", text)
	return ".git/COMMIT_EDITMSG"
}

func TestCommitMsgAsksForTheMappedDocument(t *testing.T) {
	r := newRepository(t)
	r.put("go/internal/x/gate.go", "package x\n")
	r.put("docs/gate.md", "[gate](../go/internal/x/gate.go)\n")
	r.git("add", "--", "go/internal", "docs")
	r.git("commit", "--quiet", "-m", "gate")

	r.put("go/internal/x/gate.go", "package x\n\nconst A = 1\n")
	r.git("add", "--", "go/internal")
	plain := r.message("fix: gate\n")
	r.expect(1, "docs/gate.md", "", "commit-msg", plain)
	r.expect(0, "", "", "commit-msg", r.message("fix: gate\n\nDocs-Impact: none - constante interna sem uso\n"))
	// The document counts only when it is part of the commit.
	r.put("docs/gate.md", "[gate](../go/internal/x/gate.go) with A\n")
	r.expect(1, "docs/gate.md", "", "commit-msg", r.message("fix: gate\n"))
	r.git("add", "--", "docs")
	r.expect(0, "", "", "commit-msg", plain)
	r.git("commit", "--quiet", "-m", "gate A")

	r.git("rm", "--quiet", "--", "go/internal/x/gate.go")
	r.expect(1, "go/internal/x", "", "commit-msg", plain)
	r.git("reset", "--quiet", "--hard")
	r.git("mv", "go/internal/x/gate.go", "go/internal/x/door.go")
	r.expect(1, "docs/gate.md", "", "commit-msg", plain)

	r.put(".git/MERGE_HEAD", r.git("rev-parse", "HEAD")+"\n")
	r.expect(0, "", "", "commit-msg", plain)
	if err := os.Remove(filepath.Join(r.dir, ".git/MERGE_HEAD")); err != nil {
		t.Fatal(err)
	}
	r.expect(1, "missing", "", "commit-msg", "missing")
}

const zero = "0000000000000000000000000000000000000000"

// pushed adds a bare remote that already has the base commit, then the guard and a documented file.
func pushed(t *testing.T) (repository, string) {
	r := newRepository(t)
	r.git("init", "--quiet", "--bare", ".git/remote")
	r.git("remote", "add", "origin", ".git/remote")
	r.git("push", "--quiet", "origin", "main")
	r.put("go/cmd/ciel-docguard/main.go", "package main\n")
	r.put("CHANGELOG.md", "guard\n")
	r.commit("guard")
	return r, r.git("rev-parse", "origin/main")
}

func (r repository) commit(message string) string {
	r.Helper()
	r.git("add", "--", ".")
	r.git("commit", "--quiet", "-m", message)
	return r.git("rev-parse", "HEAD")
}

// both runs the same commits as CI and as a push to the existing branch.
func (r repository) both(code int, text, base string) {
	r.Helper()
	head := r.git("rev-parse", "HEAD")
	r.expect(code, text, "", "range", base+"..HEAD")
	r.expect(code, text, "refs/heads/main "+head+" refs/heads/main "+base+"\n", "pre-push")
}

func TestRangeChecksEachCommit(t *testing.T) {
	r, base := pushed(t)
	r.both(0, "", base)
	r.put("go/internal/x/a.go", "package x\n")
	bad := r.commit("feat: a")
	r.put("CHANGELOG.md", "guard\na\n")
	r.commit("docs: a")
	// The document must be in the commit that changes the code.
	r.both(1, bad[:10], base)
}

func TestRangeUsesTheDocumentsOfEachCommit(t *testing.T) {
	r, base := pushed(t)
	r.put("go/internal/x/a.go", "package x\n")
	r.put("CHANGELOG.md", "guard\na\n")
	r.commit("feat: a without a document, so the changelog is enough")
	r.put("docs/a b ç.md", "[a](../go/internal/x/a.go)\n")
	r.commit("docs: a")
	r.both(0, "", base)
}

func TestRangeAcceptsAReasonAndOldCommits(t *testing.T) {
	r, _ := pushed(t)
	r.put("go/internal/x/a.go", "package x\n")
	r.commit("feat: a\n\nDocs-Impact: none - constante interna sem uso")
	r.both(0, "", r.git("rev-parse", "origin/main"))

	old := newRepository(t)
	base := old.git("rev-parse", "HEAD")
	old.put("go/internal/x/a.go", "package x\n")
	old.commit("feat: a before the guard")
	old.both(0, "", base)
}

func TestRangeFindsARemovedSecret(t *testing.T) {
	r, base := pushed(t)
	r.put("docs/a b ç.md", "s"+"k-"+strings.Repeat("a", 30)+"\n")
	leak := r.commit("docs: leak")
	r.put("docs/a b ç.md", "text\n")
	r.commit("docs: remove")
	r.both(1, leak[:10], base)
}

func TestRangeChecksTheLastTree(t *testing.T) {
	r, base := pushed(t)
	r.put("docs/a b ç.md", "[x](gone.md)\n")
	r.commit("docs: broken")
	r.both(1, "gone.md", base)
	r.put("docs/a b ç.md", "text\n")
	r.commit("docs: fixed")
	// The push and CI validate commits, not local exports.
	r.put("session-1.html", "private")
	r.both(0, "", base)
}

func TestPrePushRefs(t *testing.T) {
	r, base := pushed(t)
	r.put("go/internal/x/a.go", "package x\n")
	bad := r.commit("feat: a")
	r.expect(1, bad[:10], "refs/heads/new "+bad+" refs/heads/new "+zero+"\n", "pre-push")
	// The remote may have commits that were not fetched.
	r.expect(1, bad[:10], "refs/heads/main "+bad+" refs/heads/main "+strings.Repeat("1", 40)+"\n", "pre-push")
	r.expect(0, "", "(delete) "+zero+" refs/heads/old "+base+"\n", "pre-push")
	r.expect(0, "", "", "pre-push")
	r.expect(1, "pre-push", "garbage\n", "pre-push")
	r.expect(1, "uso:", "", "range", "HEAD")
	r.expect(1, "git", "", "range", "missing..HEAD")
	// A commit that a remote already has was checked before.
	r.git("push", "--quiet", "origin", "HEAD:refs/heads/other")
	r.expect(0, "", "refs/heads/main "+bad+" refs/heads/main "+base+"\n", "pre-push")
}
