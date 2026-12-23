package approval

import (
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"

	"github.com/altvoratech/ciel/internal/policy"
)

func TestChangedTarget(t *testing.T) {
	call := reviewCall(t)
	call.Tool = "write"
	call.Path = "link"
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(call.Cwd, call.Path)
	if err := os.Symlink(filepath.Join(dir, "file"), link); err != nil {
		t.Fatal(err)
	}
	var gate Gate
	if r := gate.Handle(t.Context(), Request{ID: 1, Type: "evaluate", Call: call}); r.Status != "ask" {
		t.Fatal(r)
	}
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(call.Profile, "settings.json"), link); err != nil {
		t.Fatal(err)
	}
	if r := gate.Handle(t.Context(), Request{ID: 2, Type: "answer", Ticket: 1, Answer: "approve"}); r.Status != "changed" {
		t.Fatal(r)
	}
}

func TestCommitReviewFollowsStagedContent(t *testing.T) {
	call := reviewCall(t)
	call.Command = "git commit -a -m test"
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = call.Cwd
		if err := cmd.Run(); err != nil {
			t.Fatal(err)
		}
	}
	git("init", "-q")
	stage := func(body string) {
		if err := os.WriteFile(filepath.Join(call.Cwd, "file"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		git("add", "file")
	}
	stage("before")
	var gate Gate
	if got := gate.Handle(t.Context(), Request{ID: 1, Type: "evaluate", Call: call}); got.Status != "ask" {
		t.Fatal(got)
	}
	stage("after")
	if got := gate.Handle(t.Context(), Request{ID: 2, Type: "answer", Ticket: 1, Answer: "approve"}); got.Status != "changed" {
		t.Fatal(got)
	}
}

func reviewCall(t *testing.T) policy.Call {
	return policy.Call{Mode: "build", Tool: "bash", Command: "git push -f", Cwd: t.TempDir(), Profile: t.TempDir(), Root: t.TempDir()}
}

func TestConcurrentAnswers(t *testing.T) {
	var gate Gate
	call := reviewCall(t)
	begin := Request{ID: 1, Type: "evaluate", Call: call}
	if got := gate.Handle(t.Context(), begin); got.Status != "review" {
		t.Fatal(got)
	}
	var wg sync.WaitGroup
	results := make(chan Result, 2)
	for _, id := range []uint64{2, 3} {
		wg.Go(func() {
			results <- gate.Handle(t.Context(), Request{ID: id, Type: "answer", Ticket: 1, Answer: "approve"})
		})
	}
	wg.Wait()
	a, b := <-results, <-results
	if (a.Status == "approved") == (b.Status == "approved") || a.Entry != nil || b.Entry != nil {
		t.Fatal(a, b)
	}
	begin.ID = 4
	if got := gate.Handle(t.Context(), begin); got.Status != "review" {
		t.Fatal(got)
	}
}

func TestBranch(t *testing.T) {
	var gate Gate
	req := Request{Call: reviewCall(t)}
	step := func(kind, answer, want string) Result {
		t.Helper()
		req.ID++
		req.Type, req.Answer = kind, answer
		r := gate.Handle(t.Context(), req)
		if r.Status != want {
			t.Fatalf("want %s: %+v", want, r)
		}
		return r
	}
	req.Ticket = step("evaluate", "", "review").ID
	step("answer", "cancel", "cancelled")
	step("answer", "approve", "invalid")
	req.Ticket = step("evaluate", "", "review").ID
	entry := step("answer", "refuse", "refused").Entry
	req.History = []Entry{*entry}
	step("evaluate", "", "prior-refusal")
	req.History[0].Explicit = false
	step("evaluate", "", "prior")
	req.Reopen = "other"
	step("reopen", "", "missing")
	req.Reopen = entry.IDs[0]
	req.History = append(req.History, *step("reopen", "", "reopened").Entry)
	step("evaluate", "", "review")
	req.History = nil
	step("evaluate", "", "review")
	req.Call.Command = "sudo id"
	step("evaluate", "", "deny")
	step("answer", "approve", "invalid")
	req.Call.Command = "ls"
	step("evaluate", "", "allow")
}
