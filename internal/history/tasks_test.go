package history

import (
	"fmt"
	"testing"
)

func TestTaskMetricsFollowSelectedLeaf(t *testing.T) {
	idx, path, header := fixture(t)
	entry := func(id, parent, status string, rev, second int) string {
		return fmt.Sprintf(`{"type":"message","id":%q,"parentId":%s,"timestamp":"2026-01-01T00:00:0%dZ","message":{"role":"toolResult","toolName":"tasklist","details":{"revision":%d,"lastId":1,"tasks":[{"id":1,"status":%q,"updatedAt":"2026-01-01T00:00:0%dZ"}]}}}`+"\n", id, parent, second, rev, status, second)
	}
	write(t, path, header+entry("a", "null", "in_progress", 1, 1)+entry("b", `"a"`, "completed", 2, 2)+entry("c", `"a"`, "blocked", 2, 5))
	ctx := t.Context()
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	if _, err := idx.db.ExecContext(ctx, "UPDATE entries SET events=NULL; PRAGMA user_version=0"); err != nil {
		t.Fatal(err)
	}
	if err := idx.Refresh(ctx, false); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		leaf, status string
		active       int64
	}{{"", "blocked", 4000}, {"b", "completed", 1000}, {"c", "blocked", 4000}} {
		tree, err := idx.Tree(ctx, "s1", test.leaf)
		if err != nil {
			t.Fatal(err)
		}
		tasks := tree.Metrics().Tasks
		if len(tasks) != 1 || tasks[0].Status != test.status || tasks[0].ActiveMs != test.active {
			t.Fatalf("leaf %q: %+v", test.leaf, tasks)
		}
	}
}
