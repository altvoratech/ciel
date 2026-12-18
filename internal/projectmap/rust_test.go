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
	if res.Count != 2 || i.last.Totals.ImportsMissing != 1 || !slices.Equal(i.last.Files["src/text.rs"].Exports, []string{"read"}) {
		t.Fatal(res, i.last.Files["src/text.rs"])
	}
	put(t, p.CWD, "src/text/decoder.rs", `pub fn decode() {}`)
	trace := run(t, i, Query{Action: "trace", Path: "src/io/mod.rs", To: "src/text/decoder.rs"})
	if trace.Count != 3 || i.last.Totals.ImportsMissing != 0 || len(i.last.Files["src/other.rs"].UsedBy) != 0 {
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

func TestRustNestedModulesSuperGroupsAndCrateRoots(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "src/lib.rs", `mod a; mod b; pub mod outer { pub mod inner; } fn f() { mod hidden; }
		#[cfg(feature = "xpath")] mod gated;
		#[cfg_attr(test, path = "alt.rs")] mod moved;`)
	put(t, p.CWD, "src/a.rs", `use super::b::Item; use crate::{gated, outer::inner as x, self};`)
	put(t, p.CWD, "src/b.rs", `pub struct Item;`)
	put(t, p.CWD, "src/gated.rs", ``)
	put(t, p.CWD, "src/moved.rs", ``)
	put(t, p.CWD, "src/hidden.rs", ``)
	put(t, p.CWD, "src/outer/inner.rs", `use super::super::b;`)
	put(t, p.CWD, "src/bin/tool.rs", `mod helper; use crate::helper::run;`)
	put(t, p.CWD, "src/bin/helper.rs", `pub fn run() {}`)
	put(t, p.CWD, "examples/demo/main.rs", `mod part;`)
	put(t, p.CWD, "examples/demo/part.rs", ``)
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	for name, want := range map[string][]string{
		"src/lib.rs":            {"src/a.rs", "src/b.rs", "src/gated.rs", "src/outer/inner.rs"},
		"src/a.rs":              {"src/b.rs", "src/gated.rs"},
		"src/outer/inner.rs":    {"src/b.rs"},
		"src/bin/tool.rs":       {"src/bin/helper.rs"},
		"examples/demo/main.rs": {"examples/demo/part.rs"},
	} {
		if got := slices.Compact(i.last.Files[name].Imports); !slices.Equal(got, want) {
			t.Errorf("%s imports %v, want %v", name, got, want)
		}
	}
	if len(i.last.Files["src/moved.rs"].UsedBy) != 0 || len(i.last.Files["src/hidden.rs"].UsedBy) != 0 {
		t.Fatal(i.last.Files["src/moved.rs"], i.last.Files["src/hidden.rs"])
	}
	if !slices.Contains(i.last.Files["src/lib.rs"].Signals, "Rust #[path]") {
		t.Fatal(i.last.Files["src/lib.rs"].Signals)
	}
}

func TestRustUses(t *testing.T) {
	for text, want := range map[string][]string{
		"crate::text::{read, write}":          {"crate::text"},
		"crate::{a, b::c, self, *}":           {"crate::a", "crate::b"},
		"crate::{\n\ta::{x, y},\n\tb as c\n}": {"crate::a", "crate::b"},
		"super::super::a::B":                  {"super::super::a"},
		"self::a":                             nil,
		"std::fs":                             nil,
		"crate::r#type":                       {"crate::type"},
		"{crate::a, super::b::c}":             {"crate::a", "super::b"},
	} {
		if got := rustUses(text); !slices.Equal(got, want) {
			t.Errorf("rustUses(%q) = %v, want %v", text, got, want)
		}
	}
	if got := rustUsesAt("super::*", 1); got != nil {
		t.Errorf("rustUsesAt(super::*, 1) = %v, want nil", got)
	}
	if got := rustUsesAt("super::super::b::Item", 1); !slices.Equal(got, []string{"super::b"}) {
		t.Errorf("rustUsesAt(super::super::b::Item, 1) = %v, want [super::b]", got)
	}
	if got := rustUsesAt("{crate::a, super::super::b}", 1); !slices.Equal(got, []string{"crate::a", "super::b"}) {
		t.Errorf("rustUsesAt({crate::a, super::super::b}, 1) = %v, want [crate::a super::b]", got)
	}
}

func TestRustInlineModUses(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "src/lib.rs", `mod a; mod b; mod helper;`)
	put(t, p.CWD, "src/a.rs", `pub fn run() {}
#[cfg(test)]
mod tests {
	use super::*;
	use super::super::b::Item;
	use crate::helper::assist;
}`)
	put(t, p.CWD, "src/b.rs", `pub struct Item;`)
	put(t, p.CWD, "src/helper.rs", `pub fn assist() {}`)
	i := openTest(t, p)
	run(t, i, Query{Action: "overview"})
	want := []string{"src/b.rs", "src/helper.rs"}
	if got := slices.Compact(i.last.Files["src/a.rs"].Imports); !slices.Equal(got, want) {
		t.Fatalf("src/a.rs imports %v, want %v", got, want)
	}
}
