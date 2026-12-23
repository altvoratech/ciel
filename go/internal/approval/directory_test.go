package approval

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/altvoratech/ciel/internal/policy"
)

func external(t *testing.T) Request {
	t.Helper()
	call := reviewCall(t)
	call.Builtin, call.Tool, call.Command = true, "write", ""
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	call.Path = filepath.Join(dir, "out", "file")
	return Request{ID: 1, Type: "evaluate", Call: call, Branch: Branch{Session: "session", File: filepath.Join(call.Profile, "session.jsonl"), Project: call.Cwd, Profile: call.Profile}}
}

func TestCanonicalDirectory(t *testing.T) {
	req := external(t)
	dir := filepath.Dir(req.Call.Path)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir+"-other", filepath.Join(dir, "escape")); err != nil {
		t.Fatal(err)
	}
	grant := Grant{Directory: dir}
	for _, test := range []struct {
		path string
		ok   bool
	}{
		{req.Call.Path, true}, {filepath.Join(dir, "sub", "file"), true},
		{dir + "-other/file", false}, {filepath.Join(dir, "escape", "file"), false},
		{dir + "/../other/file", false}, {filepath.Join(dir, ".git", "config"), false},
	} {
		var gate Gate
		req.Call.Path = test.path
		got := gate.Handle(t.Context(), req)
		if grant.covers(got.Directory) != test.ok {
			t.Fatalf("%s: %+v", test.path, got)
		}
	}
	req.Call.Path = filepath.Join(dir, "file")
	var gate Gate
	first := gate.Handle(t.Context(), req)
	req.History = []Entry{{Refused: true, Explicit: true, IDs: []string{first.Findings[0].ID}}}
	req.ID++
	if got := gate.Handle(t.Context(), req); got.Status != "prior-refusal" || got.Directory != "" {
		t.Fatal(got)
	}
}

func TestDirectoryOffer(t *testing.T) {
	req := external(t)
	for _, tool := range []string{"write", "edit", "bash", "mcp__x__write_file"} {
		call := req.Call
		call.Tool = tool
		if tool == "bash" {
			call.Command = "echo hi > " + call.Path
		}
		var gate Gate
		q := req
		q.Call = call
		got := gate.Handle(t.Context(), q)
		want := ""
		if tool == "write" || tool == "edit" {
			want = filepath.Dir(call.Path)
		}
		if got.Directory != want {
			t.Fatalf("%s: %+v", tool, got)
		}
	}
	for _, change := range []func(*policy.Call){
		func(c *policy.Call) { c.Builtin = false }, func(c *policy.Call) { c.Destructive = true },
		func(c *policy.Call) { c.Mode = "ask" }, func(c *policy.Call) { c.Mode = "plan" },
		func(c *policy.Call) { c.Path = filepath.Join(c.Cwd, "local") },
		func(c *policy.Call) { c.Path = filepath.Join(c.Profile, "settings.json") },
		func(c *policy.Call) { c.Path = filepath.Join(filepath.Dir(c.Path), ".env") },
	} {
		var gate Gate
		q := req
		change(&q.Call)
		if got := gate.Handle(t.Context(), q); got.Directory != "" {
			t.Fatal(got)
		}
		if got := gate.Handle(t.Context(), Request{ID: 2, Type: "answer", Ticket: 1, Answer: grantAnswer}); got.Status != "invalid" {
			t.Fatal(got)
		}
	}
}
