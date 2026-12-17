package projectmap

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
)

func TestRustModuleGraph(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "src/main.rs", `mod text; pub mod io; mod local {} // mod phantom;
		#[path = "custom.rs"] mod other;`)
	put(t, p.CWD, "src/text.rs", `pub fn read() {} mod decoder;`)
	put(t, p.CWD, "src/io/mod.rs", `use crate::text::{read, write}; use std::fs;`)
	put(t, p.CWD, "src/other.rs", `pub struct Other;`)
	i := openTest(t, p)
	res := run(t, i, Query{Action: "impact", Path: "src/text.rs"})
	if res.Count != 2 || res.Totals.ImportsMissing != 1 || !slices.Equal(i.last.Files["src/text.rs"].Exports, []string{"read"}) {
		t.Fatal(res, i.last.Files["src/text.rs"])
	}
	put(t, p.CWD, "src/text/decoder.rs", `pub fn decode() {}`)
	trace := run(t, i, Query{Action: "trace", Path: "src/io/mod.rs", To: "src/text/decoder.rs"})
	if trace.Count != 3 || trace.Totals.ImportsMissing != 0 || len(i.last.Files["src/other.rs"].UsedBy) != 0 {
		t.Fatal(trace)
	}
}

func TestRustReparseDoesNotInventChanges(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "src/lib.rs", `mod text;`)
	put(t, p.CWD, "src/text.rs", `pub fn read() {}`)
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	// Simulate facts saved by the inventory-only parser, with the original digests.
	if _, err := i.db.Exec(`UPDATE facts_v1 SET data = '{"Lines":1}'`); err != nil {
		t.Fatal(err)
	}
	put(t, p.CWD, "README.md", "new")
	reopened := openTest(t, p)
	diff := run(t, reopened, Query{Action: "diff"})
	var added change
	if len(diff.Items) != 1 || json.Unmarshal(diff.Items[0], &added) != nil || added != (change{"README.md", "added"}) ||
		!slices.Equal(reopened.last.Files["src/text.rs"].UsedBy, []string{"src/lib.rs"}) {
		t.Fatal(diff, reopened.last.Files["src/text.rs"])
	}
}
