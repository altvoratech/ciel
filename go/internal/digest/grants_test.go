package digest

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/history"
)

func TestGrantDigest(t *testing.T) {
	ctx := t.Context()
	p := config.Project{Profile: t.TempDir(), CWD: t.TempDir()}
	dir := t.TempDir()
	idx, err := history.Open(ctx, p, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	const stamp = `"timestamp":"2026-12-16T15:00:00.000Z"`
	raw := fmt.Sprintf(`{"type":"session","version":3,"id":"session","cwd":%q,%s}`+"\n", p.CWD, stamp)
	parent := "null"
	for i, status := range []string{"approved", "granted", "reused", "reused", "revoked"} {
		kind := "ciel-aprovacao"
		if status == "reused" || status == "approved" {
			kind = "ciel-decisao"
		}
		raw += fmt.Sprintf(`{"type":"custom","id":"e%d","parentId":%s,%s,"customType":%q,"data":{"status":%q,"grantId":"secret-id","directory":"/secret/path"}}`+"\n", i, parent, stamp, kind, status)
		parent = fmt.Sprintf(`"e%d"`, i)
	}
	if err := os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	tree, err := idx.Branch(ctx, "session", "")
	if err != nil {
		t.Fatal(err)
	}
	report, err := summarize(ctx, idx, tree)
	if err != nil {
		t.Fatal(err)
	}
	for status, want := range map[string]int{"approved": 1, "granted": 1, "reused": 2, "revoked": 1} {
		if report.Decisions[status] != want || tree.Metrics().Decisions[status] != want {
			t.Fatal(report.Decisions)
		}
	}
	data, err := json.Marshal(report)
	if err != nil || bytes.Contains(data, []byte("secret")) {
		t.Fatal("private grant leaked or invalid digest", err)
	}
}
