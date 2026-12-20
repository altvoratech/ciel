package tasklist

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

var epoch = time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

func apply(t *testing.T, s Snapshot, items ...Item) Snapshot {
	t.Helper()
	next, err := s.Apply(Change{Revision: s.Revision, Tasks: items}, epoch.Add(time.Duration(s.Revision)*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	return next
}

func reject(t *testing.T, s Snapshot, change Change) {
	t.Helper()
	next, err := s.Apply(change, epoch.Add(time.Hour))
	if err == nil || !reflect.DeepEqual(next, s) {
		t.Fatalf("expected atomic rejection, got %+v, %v", next, err)
	}
}

func TestLifecycle(t *testing.T) {
	s := apply(t, Snapshot{}, Item{Content: " Build ", Status: Pending})
	item := s.Tasks[0].Item
	if item.ID != 1 || item.Content != "Build" || s.Revision != 1 || s.Tasks[0].CreatedAt != epoch {
		t.Fatal(s)
	}
	item.Status = InProgress
	s = apply(t, s, item)
	item.Status, item.BlockReason = Blocked, "approval"
	s = apply(t, s, item)
	if got := apply(t, s, item); !reflect.DeepEqual(got, s) {
		t.Fatal("unchanged list advanced revision or timestamp")
	}
	item.Status, item.BlockReason = InProgress, ""
	s = apply(t, s, item)
	item.Status = Completed
	s = apply(t, s, item)
	task := s.Tasks[0]
	if task.CreatedAt != epoch || !task.StartedAt.Equal(epoch.Add(time.Minute)) || !task.CompletedAt.Equal(epoch.Add(4*time.Minute)) {
		t.Fatal(task)
	}
	item.Status = InProgress
	reopened := apply(t, s, item)
	if reopened.Tasks[0].Attempts != 3 || task.Attempts != 2 {
		t.Fatal("starting, resuming and reopening each count once")
	}
	if reopened.Tasks[0].CompletedAt != nil || s.Tasks[0].CompletedAt == nil {
		t.Fatal("reopening must only clear completion on the new branch")
	}
}

func TestTransitionMatrix(t *testing.T) {
	valid := map[Status][]Status{
		Pending:    {Pending, InProgress, Blocked},
		InProgress: {InProgress, Blocked, Completed},
		Blocked:    {Blocked, InProgress},
		Completed:  {Completed, InProgress},
	}
	for from, targets := range valid {
		for to := range valid {
			if allowed(from, to) != slices.Contains(targets, to) {
				t.Errorf("unexpected transition %s -> %s", from, to)
			}
		}
	}
}

func TestBranchReplayAndReplacement(t *testing.T) {
	parent := apply(t, Snapshot{}, Item{Content: "same", Status: Pending}, Item{Content: "same", Status: Pending})
	raw, err := json.Marshal(parent)
	if err != nil {
		t.Fatal(err)
	}
	var restored Snapshot
	if err := json.Unmarshal(raw, &restored); err != nil {
		t.Fatal(err)
	}
	a, b := restored.Tasks[0].Item, restored.Tasks[1].Item
	a.Content = "renamed"
	left := apply(t, restored, b, a)
	right := apply(t, parent, b, a)
	if !reflect.DeepEqual(left, right) || left.Tasks[1].ID != 1 || left.Tasks[0].UpdatedAt != epoch || parent.Tasks[0].Content != "same" {
		t.Fatal(left, right, parent)
	}
	if apply(t, left, a, b).Revision != 3 {
		t.Fatal("reordering alone must advance the revision")
	}
	for _, change := range []Change{
		{Revision: 0, Tasks: []Item{a, b}},
		{Revision: 1, Tasks: []Item{a}},
		{Revision: 1, Tasks: []Item{}},
		{Revision: 1, Tasks: []Item{a, a, b}},
		{Revision: 1, Tasks: []Item{a, b}, Cancel: []int{1}},
		{Revision: 1, Tasks: []Item{}, Cancel: []int{1, 1, 2}},
		{Revision: 1, Tasks: []Item{a, b, {ID: 8, Content: "unknown", Status: Pending}}},
	} {
		reject(t, parent, change)
	}
	cleared, err := parent.Apply(Change{Revision: 1, Tasks: []Item{}, Cancel: []int{1, 2}}, epoch.Add(time.Hour))
	if err != nil || len(cleared.Tasks) != 0 {
		t.Fatal(cleared, err)
	}
	if apply(t, cleared, Item{Content: "new", Status: Pending}).Tasks[0].ID != 3 {
		t.Fatal("clearing recycled an ID")
	}
}

func TestDependencies(t *testing.T) {
	a := Item{Content: "build", Status: InProgress}
	b := Item{Content: "test", Status: Blocked, BlockedBy: []int{1}}
	c := Item{Content: "release", Status: Blocked, BlockedBy: []int{2, 1}}
	s := apply(t, Snapshot{}, a, b, c)
	if !slices.Equal(c.BlockedBy, []int{2, 1}) || !slices.Equal(s.Tasks[2].BlockedBy, []int{1, 2}) {
		t.Fatal("dependency sorting mutated input or failed to normalize")
	}
	a.ID, b.ID, c.ID = 1, 2, 3
	for _, deps := range [][]int{{1}, {3}, {4}, {2, 2}} {
		blocked := a
		blocked.Status, blocked.BlockedBy = Blocked, deps
		reject(t, s, Change{Revision: 1, Tasks: []Item{blocked, b, c}})
	}
	b.Status, b.BlockedBy = InProgress, nil
	reject(t, s, Change{Revision: 1, Tasks: []Item{a, b, c}})
	a.Status = Completed
	next := apply(t, s, c, b, a)
	if next.Tasks[0].Status != Blocked || next.Tasks[1].Status != InProgress {
		t.Fatal(next)
	}
}

func TestInputLimits(t *testing.T) {
	for _, item := range []Item{
		{Content: " ", Status: Pending}, {Content: "x\ny", Status: Pending},
		{Content: "x\u202ey", Status: Pending}, {Content: "x", Status: "invalid"},
		{Content: strings.Repeat("á", 241), Status: Pending}, {Content: "x", Status: Blocked},
		{Content: "x", Status: Pending, BlockReason: "unexpected"},
	} {
		reject(t, Snapshot{}, Change{Tasks: []Item{item}})
	}
	items := slices.Repeat([]Item{{Content: strings.Repeat("á", 240), Status: Pending}}, 31)
	reject(t, Snapshot{}, Change{Tasks: items})
	apply(t, Snapshot{}, items[:30]...)
	reject(t, Snapshot{}, Change{})
}
