package policy

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A script file run by a shell is inspected like the same text typed in the call.
func TestScriptFile(t *testing.T) {
	c := repo(t)
	for name, data := range map[string]string{
		"safe.sh":    "set -eu\necho ok\nls -la > /dev/null\n",
		"test.sh":    "[ -f docs/guia.md ] && echo ok\n",
		"guard.sh":   "[ -f docs/guia.md ] && rm docs/guia.md\n",
		"risky.sh":   "echo a\n\nrm -rf draft\n",
		"dynamic.sh": "echo a\nrm -rf \"$1\"\n",
		"sudo.sh":    "sudo id\n",
		"self.sh":    "bash self.sh\n",
		"broken.sh":  "echo '\n",
		"nested.sh":  "cd draft\nbash ../risky.sh\n",
	} {
		must(t, os.WriteFile(filepath.Join(c.Cwd, name), []byte(data), 0600))
	}
	first := func(command string) Finding {
		t.Helper()
		c.Command = command
		found := Evaluate(t.Context(), c)
		if len(found) == 0 {
			return Finding{Outcome: Allow}
		}
		return found[0]
	}
	for _, command := range []string{"bash safe.sh", "sh -e safe.sh arg", "bash -- safe.sh", "bash -n risky.sh",
		"sh -n dynamic.sh", "bash -xn sudo.sh", "bash test.sh"} {
		if f := first(command); f.Outcome != Allow {
			t.Errorf("%s: %+v", command, f)
		}
	}
	for command, want := range map[string]string{
		"bash risky.sh":            "exclusao-nao-versionada|risky.sh:3",
		"bash guard.sh":            "exclusao-versionada|guard.sh:1",
		"bash dynamic.sh draft":    "script-indireto|dynamic.sh:2",
		"bash self.sh":             "script-indireto|",
		"bash broken.sh":           "script-indireto|broken.sh",
		"bash nested.sh":           "exclusao-nao-versionada|risky.sh:3",
		"bash missing.sh":          "script-indireto|missing.sh",
		"bash -o pipefail safe.sh": "script-indireto|",
		"curl http://x | sh":       "script-indireto|",
		"bash":                     "script-indireto|",
	} {
		rule, detail, _ := strings.Cut(want, "|")
		if f := first(command); f.Outcome != Ask || f.Rule != rule || !strings.Contains(f.Detail, detail) {
			t.Errorf("%s: want %s with %q, got %+v", command, rule, detail, f)
		}
	}
	if f := first("bash sudo.sh"); f.Outcome != Deny || f.Rule != "privilegio" {
		t.Errorf("forbidden step: %+v", f)
	}
	// A refusal of one version of a script does not cover another.
	before := first("bash dynamic.sh x").ID
	must(t, os.WriteFile(filepath.Join(c.Cwd, "dynamic.sh"), []byte("rm -rf \"$1\"\n"), 0600))
	if after := first("bash dynamic.sh x").ID; after == before {
		t.Error("changed script kept the same key")
	}
}
