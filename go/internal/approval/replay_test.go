package approval

import (
	"path/filepath"
	"testing"
)

// Order, target hierarchy and risk classes from the 29-approval session.
// Shell strings are synthetic inputs to Evaluate, never executed. No transcript,
// credentials or original file contents are needed to replay this test.
func TestReplayDirectoryReviews(t *testing.T) {
	type action struct{ tool, dir string }
	steps := []action{
		{"write", "experiment/manifest"}, {"write", "experiment/skills/html"}, {"write", "experiment/skills/digest"}, {"write", "experiment/scripts"},
		{"deny", "escrita-alvo-dinamico"}, {"bash", "script"}, {"bash", "script"}, {"bash", "script"},
		{"edit", "."}, {"edit", "."}, {"write", "."}, {"write", "a"}, {"write", "a/skills/html"}, {"write", "a/skills/digest"}, {"write", "."},
		{"write", "b/hooks"}, {"write", "b/skills/html"}, {"write", "b/skills/digest"}, {"write", "b/scripts"}, {"bash", "script"},
		{"deny", "inspecao-inconclusiva"}, {"write", "b"}, {"edit", "."}, {"bash", "outside"},
		{"write", "b/scripts"}, {"write", "b/hooks"}, {"write", "b/skills/html"}, {"write", "b/skills/digest"}, {"edit", "."}, {"write", "b/scripts"}, {"bash", "outside"}, {"deny", "comando-dinamico"},
	}
	type counts struct{ dialogs, granted, reused, bash, denied int }
	for _, persistent := range []bool{false, true} {
		req := external(t)
		root := filepath.Dir(filepath.Dir(req.Call.Path))
		var gate Gate
		var got counts
		for i, step := range steps {
			req.ID++
			req.Call.Tool = step.tool
			req.Call.Command = ""
			req.Call.Path = ""
			switch step.tool {
			case "deny":
				req.Call.Tool = "bash"
				req.Call.Command = map[string]string{"escrita-alvo-dinamico": `echo x > "$dest"`, "inspecao-inconclusiva": "echo '", "comando-dinamico": "$TOOL x"}[step.dir]
			case "bash":
				req.Call.Command = "bash missing.sh"
				if step.dir == "outside" {
					req.Call.Command = "echo x > " + filepath.Join(root, "out")
				}
			default:
				req.Call.Path = filepath.Join(root, step.dir, "example.txt")
			}
			r := gate.Handle(t.Context(), req)
			if step.tool == "deny" {
				if r.Status != "deny" || r.Findings[0].Rule != step.dir {
					t.Fatalf("step %d: %+v", i, r)
				}
				got.denied++
				continue
			}
			if r.Status == "reused" && step.tool != "bash" {
				got.reused++
				continue
			}
			if r.Status != "ask" {
				t.Fatalf("step %d: %+v", i, r)
			}
			got.dialogs++
			answer := "approve"
			if step.tool == "bash" {
				got.bash++
				if r.Directory != "" {
					t.Fatal(r)
				}
			} else if persistent {
				answer = grantAnswer
			}
			req.ID++
			result := gate.Handle(t.Context(), Request{Type: "answer", ID: req.ID, Ticket: r.ID, Answer: answer, Parent: "anchor"})
			if answer == grantAnswer && result.Status == "granted" {
				got.granted++
				req.Branch.Refs = append(req.Branch.Refs, Reference{ID: result.Grants[0].ID, Parent: "anchor"})
			} else if result.Status != "approved" {
				t.Fatal(result)
			}
		}
		t.Logf("persistent=%t: %+v", persistent, got)
		want := counts{dialogs: 29, bash: 6, denied: 3}
		if persistent {
			want = counts{dialogs: 11, granted: 5, reused: 18, bash: 6, denied: 3}
		}
		if got != want {
			t.Fatalf("want %+v, got %+v", want, got)
		}
	}
}
