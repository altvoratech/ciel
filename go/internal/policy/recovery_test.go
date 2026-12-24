package policy

import (
	"context"
	"strings"
	"testing"
)

func TestRecoveryReasons(t *testing.T) {
	c := repo(t)
	for _, tc := range []struct{ mode, command, rule, hint string }{
		{"build", "mv -n -t draft docs/guia.md", "target-directory", "directory last"},
		{"build", "cp --target-directory=draft docs/guia.md", "target-directory", "directory last"},
		{"build", "echo test > \"$dest\"", "escrita-alvo-dinamico", "literal destination"},
		{"build", `for d in .; do git -C "$d" status; done`, "git-alvo-indireto", "explicit repository"},
		{"ask", "ls", "modo", "declared readers"},
	} {
		c.Mode, c.Command = tc.mode, tc.command
		got := Evaluate(context.Background(), c)
		if len(got) != 1 || got[0].Outcome != Deny || got[0].Rule != tc.rule || !strings.Contains(got[0].Reason, tc.hint) {
			t.Errorf("%s: %v", tc.command, got)
		}
	}
}
