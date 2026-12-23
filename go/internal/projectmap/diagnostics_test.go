package projectmap

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/executor"
)

func TestDiagnostics(t *testing.T) {
	p := config.Project{CWD: t.TempDir(), Profile: t.TempDir()}
	put(t, p.CWD, "a.ts", `import "./b.js"`)
	put(t, p.CWD, "b.ts", `import "./a.js"`)
	put(t, p.CWD, "c.ts", `import "./a.js"`)
	put(t, p.CWD, "d.ts", `import "./missing.js"`+strings.Repeat("\n// line", 810))
	i := openTest(t, p)
	for action, count := range map[string]int{"duplicates": 1, "broken-imports": 1, "hotspots": 1, "cycles": 1, "coverage": 4} {
		result := run(t, i, Query{Action: action, Limit: 1})
		if result.Count != count || len(result.Items) != 1 {
			t.Fatalf("%s: %+v", action, result)
		}
		if action == "cycles" && string(result.Items[0]) != `{"members":["a.ts","b.ts"]}` {
			t.Fatalf("cycle: %s", result.Items[0])
		}
	}
}

func TestIncompleteInventory(t *testing.T) {
	for _, meta := range []string{`{"count":1,"truncated":true}`, `{"count":2}`, `{"count":-1}`} {
		if _, err := decodeInventory(executor.Frame{Kind: executor.Result, JSON: json.RawMessage(meta), Payload: []byte("fa\x00")}); err == nil {
			t.Fatal(meta)
		}
	}
}
