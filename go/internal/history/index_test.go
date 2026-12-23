package history

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/altvoratech/ciel/internal/config"
	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const stamp = `"timestamp":"2026-12-16T15:00:00.000Z"`

const fork = `{"type":"message","id":"a","parentId":null,` + stamp + `,"message":{"role":"user","content":"secret-user"}}
{"type":"message","id":"b","parentId":"a",` + stamp + `,"message":{"role":"assistant","stopReason":"error","errorMessage":"secret-error","usage":{"input":5}}}
{"type":"context_edit","id":"c","parentId":"b",` + stamp + `,"targetId":"b","replacement":null}
{"type":"message","id":"d","parentId":"c",` + stamp + `,"message":{"role":"assistant","stopReason":"toolUse","model":"secret-model","content":[{"type":"thinking","thinking":"secret-thought"}],"usage":{"input":10,"output":3,"reasoning":1,"cacheRead":20,"cacheWrite":4,"cost":{"total":0.25}}}}
{"type":"custom","id":"e","parentId":"d",` + stamp + `,"customType":"ciel-aprovacao","data":{"tool":"secret-plugin","toolCallId":"secret-child","parentToolCallId":"secret-root","status":"refused","rules":[{"reason":"secret-rule"}]}}
{"type":"message","id":"f","parentId":"e",` + stamp + `,"message":{"role":"toolResult","toolName":"codemode","toolCallId":"secret-root","usage":{"output":2},"nestedCalls":{"calls":[{"id":"secret-child","name":"secret-plugin","status":"error","arguments":{"x":"secret-path"}}]}}}
{"type":"compaction","id":"g","parentId":"f",` + stamp + `,"firstKeptEntryId":"d","tokensBefore":126,"summary":"secret-summary","usage":{"input":2}}
{"type":"branch_summary","id":"h","parentId":"a",` + stamp + `,"fromId":"g","summary":"secret-branch"}
{"type":"message","id":"i","parentId":"h",` + stamp + `,"message":{"role":"assistant","stopReason":"stop","usage":{"output":7}}}
`

func fixture(t *testing.T) (*Index, string, string) {
	t.Helper()
	p := config.Project{CWD: t.TempDir(), Profile: filepath.Join(t.TempDir(), "profile?#%")}
	dir := t.TempDir()
	index, err := Open(t.Context(), p, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { index.Close() })
	header := fmt.Sprintf(`{"type":"session","version":3,"id":"s1","cwd":%q,%s}`+"\n", p.CWD, stamp)
	return index, filepath.Join(dir, "secret-file.jsonl"), header
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestBranchesRecoveryAndPrivacy(t *testing.T) {
	idx, path, header := fixture(t)
	ctx := t.Context()
	raw := header + strings.ReplaceAll(fork, "\n", "\r\n")
	write(t, path, raw)
	write(t, path+".jsonl", fmt.Sprintf(`{"type":"session","version":3,"id":"s1","cwd":%q,%s}`+"\n", idx.project.CWD+"-other", stamp)+fork)
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	list, err := idx.List(ctx)
	if err != nil || len(list) != 1 || list[0].Entries != 9 || list[0].Leaf != "i" {
		t.Fatalf("lista %v: %v", list, err)
	}
	full, err := idx.Tree(ctx, "s1", "")
	if err != nil || len(full.Nodes) != 9 || full.Nodes[6].Kept != "d" || full.Nodes[6].Tokens != 126 ||
		full.Nodes[2].Target != "b" || full.Nodes[7].From != "g" || *full.Nodes[7].Parent != "a" {
		t.Fatalf("árvore %+v: %v", full, err)
	}
	left, err := idx.Tree(ctx, "", "g")
	if err != nil || left.Entries != 7 || left.Leaf != "g" {
		t.Fatalf("ramo %+v: %v", left, err)
	}
	r := left.Metrics()
	if encoded, err := json.Marshal(r); err != nil || bytes.Contains(encoded, []byte("secret")) {
		t.Fatalf("relatório com dados privados ou inválido: %v", err)
	}
	if r.Requests != 2 || r.Retries != 1 || r.Tools != 2 || r.Errors != 2 || r.Decisions["refused"] != 1 ||
		r.Usage.Input != 17 || r.Usage.Output != 5 || r.Usage.Cost.Total != .25 || r.Usage.CacheRead != 20 || r.Usage.CacheWrite != 4 {
		t.Fatalf("consumo incorreto: %+v", r)
	}
	if len(r.Events) != 6 || r.Events[1].RetryOf != 2 || r.Events[2].Call == "" || r.Events[2].Call != r.Events[4].Call ||
		r.Events[4].ParentCall != r.Events[3].Call || r.Events[4].Request != 4 || r.Events[4].Turn != 1 {
		t.Fatalf("eventos sem correlação: %+v", r.Events)
	}
	right, err := idx.Tree(ctx, "s1", "i")
	if err != nil || right.Entries != 3 || right.Metrics().Usage.Output != 7 || right.Metrics().Retries != 0 {
		t.Fatalf("ramo misturado: %+v: %v", right, err)
	}
	if _, err := idx.Tree(ctx, "", "missing"); err == nil {
		t.Fatal("entrada desconhecida aceita")
	}
	if _, err := idx.Tree(ctx, "missing", ""); err == nil {
		t.Fatal("sessão desconhecida aceita")
	}
	if err := idx.Close(); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(idx.project.DataDir())
	if err != nil || len(files) != 1 {
		t.Fatalf("índice: %v %v", files, err)
	}
	db := filepath.Join(idx.project.DataDir(), files[0].Name())
	disk, err := os.ReadFile(db)
	if err != nil || bytes.Contains(disk, []byte("secret")) {
		t.Fatalf("dados privados no SQLite ou leitura falhou: %v", err)
	}
	if err := os.Remove(db); err != nil {
		t.Fatal(err)
	}
	rebuilt, err := Open(ctx, idx.project, idx.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer rebuilt.Close()
	if err := rebuilt.Refresh(ctx, true); err != nil {
		t.Fatal(err)
	}
	again, err := rebuilt.Tree(ctx, "s1", "")
	if err != nil || !reflect.DeepEqual(full, again) {
		t.Fatalf("reconstrução divergente: %+v: %v", again, err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != raw {
		t.Fatal("a reconstrução alterou a fonte")
	}
}

func TestWalkRequiresIndexedRevision(t *testing.T) {
	idx, path, header := fixture(t)
	ctx := t.Context()
	write(t, path, header+fork)
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	tree, err := idx.Branch(ctx, "", "")
	if err != nil {
		t.Fatal(err)
	}
	var visited []string
	visit := func(e Entry, raw []byte) error {
		if !json.Valid(raw) {
			t.Fatal("registro inválido")
		}
		visited = append(visited, e.ID)
		return nil
	}
	if err := idx.Walk(ctx, tree, visit); err != nil || !reflect.DeepEqual(visited, []string{"a", "h", "i"}) {
		t.Fatalf("ramo incorreto: %v, %v", visited, err)
	}
	write(t, path, header+fork+"\n")
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	visited = nil
	if err := idx.Walk(ctx, tree, visit); err == nil || len(visited) > 0 {
		t.Fatal("misturou revisões da sessão")
	}
}

func TestInterruptedAppendAndCorruption(t *testing.T) {
	idx, path, header := fixture(t)
	ctx := t.Context()
	prefix := header + fork
	end := `{"type":"compaction","id":"j","parentId":"i",` + stamp + `,"firstKeptEntryId":"j","summary":"` + strings.Repeat("é", 80000) + `"}`
	write(t, path, prefix+end[:len(end)-3])
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	got, err := idx.Tree(ctx, "", "")
	if err != nil || !got.Partial || got.Leaf != "i" {
		t.Fatalf("última linha parcial: %+v, %v", got, err)
	}
	write(t, path, prefix+end)
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	got, err = idx.Tree(ctx, "", "")
	if err != nil || got.Partial || got.Leaf != "j" || got.Nodes[9].Kept != "j" {
		t.Fatalf("linha recuperada: %+v, %v", got, err)
	}
	for _, bad := range []string{
		`{"secret":`, `{"type":"message","id":"a","parentId":null,` + stamp + `}`,
		`{"type":"message","id":"z","parentId":"missing",` + stamp + `}`,
		`{"type":"compaction","id":"k","parentId":"i","firstKeptEntryId":"x",` + stamp + `}`,
	} {
		write(t, path, prefix+bad+"\n")
		if err := idx.Refresh(ctx, true); err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("erro inesperado: %v", err)
		}
		after, err := idx.Tree(ctx, "", "")
		if err != nil || !reflect.DeepEqual(after, got) {
			t.Fatalf("perdeu o índice confirmado: %v", err)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	if list, err := idx.List(ctx); err != nil || len(list) != 0 {
		t.Fatalf("sessão apagada ainda visível: %v, %v", list, err)
	}
}

func TestSQLiteFullRollback(t *testing.T) {
	idx, path, header := fixture(t)
	ctx := t.Context()
	write(t, path, header+fork)
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	var pages int
	if err := idx.db.QueryRow("PRAGMA page_count").Scan(&pages); err != nil {
		t.Fatal(err)
	}
	if _, err := idx.db.Exec(fmt.Sprintf("PRAGMA max_page_count=%d", pages)); err != nil {
		t.Fatal(err)
	}
	var data strings.Builder
	data.WriteString(header)
	for j := range 500 {
		fmt.Fprintf(&data, `{"type":"message","id":"m%d","parentId":null,%s,"message":{"role":"user"}}`+"\n", j, stamp)
	}
	write(t, path, data.String())
	var full *sqlite.Error
	if err := idx.Refresh(ctx, true); !errors.As(err, &full) || full.Code() != sqlite3.SQLITE_FULL {
		t.Fatalf("esperado SQLITE_FULL, recebido %v", err)
	}
	if tree, err := idx.Tree(ctx, "", ""); err != nil || tree.Entries != 9 {
		t.Fatalf("rollback: %d, %v", tree.Entries, err)
	}
	if _, err := idx.db.Exec("PRAGMA max_page_count=10000"); err != nil {
		t.Fatal(err)
	}
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	if tree, err := idx.Tree(ctx, "", ""); err != nil || tree.Entries != 500 {
		t.Fatalf("recuperação: %d, %v", tree.Entries, err)
	}
}

func TestConcurrentRefresh(t *testing.T) {
	idx, path, header := fixture(t)
	ctx := t.Context()
	write(t, path, header+fork)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := idx.Refresh(cancelled, false); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	for n := range 6 {
		group.Go(func() {
			other, err := Open(ctx, idx.project, idx.dir)
			if err != nil {
				t.Error(err)
				return
			}
			defer other.Close()
			if err := other.Refresh(ctx, n%2 == 0); err != nil {
				t.Error(err)
				return
			}
			tree, err := other.Tree(ctx, "", "")
			if err != nil || tree.Entries != 9 || tree.Metrics().Requests != 3 {
				t.Errorf("dados incompletos: %d, %v", tree.Entries, err)
			}
		})
	}
	group.Wait()
}
