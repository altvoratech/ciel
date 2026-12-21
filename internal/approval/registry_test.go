package approval

import (
	"os"
	"path/filepath"
	"testing"
)

func issue(t *testing.T, req Request) Request {
	t.Helper()
	var gate Gate
	r := gate.Handle(t.Context(), req)
	if r.Directory == "" {
		t.Fatal(r)
	}
	got := gate.Handle(t.Context(), Request{Type: "answer", ID: req.ID + 1, Ticket: req.ID, Answer: grantAnswer, Parent: "before"})
	if got.Status != "granted" || len(got.Grants) != 1 {
		t.Fatal(got)
	}
	req.Branch.Refs = []Reference{{ID: got.Grants[0].ID, Parent: "before"}}
	return req
}

func TestPrivateBranch(t *testing.T) {
	req := issue(t, external(t))
	evaluate := func(q Request, want string) {
		t.Helper()
		var resumed Gate
		if got := resumed.Handle(t.Context(), q); got.Status != want {
			t.Fatalf("%s: %+v", want, got)
		}
	}
	req.Call.Tool = "edit"
	req.Call.Path = filepath.Join(filepath.Dir(req.Call.Path), "sub", "second")
	evaluate(req, "reused")
	for _, change := range []func(*Request){
		func(q *Request) { q.Branch.Session = "other" }, func(q *Request) { q.Branch.File += ".copy" },
		func(q *Request) { q.Branch.Refs = nil }, func(q *Request) { q.Branch.Refs[0].ID = "forged" },
		func(q *Request) { q.Branch.Refs[0].Parent = "reparented" },
		func(q *Request) { q.Call.Cwd = t.TempDir(); q.Branch.Project = q.Call.Cwd },
		func(q *Request) { q.Call.Tool = "bash"; q.Call.Command = "echo x > " + q.Call.Path },
	} {
		q := req
		q.Branch.Refs = []Reference{req.Branch.Refs[0]}
		change(&q)
		evaluate(q, "ask")
	}
	var gate Gate
	list := gate.Handle(t.Context(), Request{ID: 1, Type: "permissions", Branch: req.Branch})
	if len(list.Grants) != 1 || list.Grants[0].Uses != 1 {
		t.Fatal(list)
	}
	revoke := gate.Handle(t.Context(), Request{ID: 2, Type: "revoke", Branch: req.Branch, Revoke: list.Grants[0].ID})
	if len(revoke.Grants) != 1 {
		t.Fatal(revoke)
	}
	evaluate(req, "ask")
}

func TestRecheckGrant(t *testing.T) {
	req := external(t)
	var gate Gate
	if got := gate.Handle(t.Context(), req); got.Directory == "" {
		t.Fatal(got)
	}
	if err := os.Symlink(req.Call.Profile, filepath.Dir(req.Call.Path)); err != nil {
		t.Fatal(err)
	}
	got := gate.Handle(t.Context(), Request{ID: 2, Type: "answer", Ticket: 1, Answer: grantAnswer})
	if got.Status != "changed" || len(got.Grants) != 0 {
		t.Fatal(got)
	}
}

func TestOtherRisks(t *testing.T) {
	req := issue(t, external(t))
	dir := filepath.Dir(req.Call.Path)
	if err := os.WriteFile(filepath.Join(filepath.Dir(dir), "package.json"), []byte(`{"scripts":{"gen":"echo ok > out/file"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	var gate Gate
	if got := gate.Handle(t.Context(), req); got.Status != "review" || got.Directory != "" {
		t.Fatal(got)
	}
	req.ID++
	req.Call.ProtectedPaths = true
	req.Call.Path = filepath.Join(dir, ".env")
	if got := gate.Handle(t.Context(), req); got.Status != "deny" {
		t.Fatal(got)
	}
}
