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

func TestPointChanges(t *testing.T) {
	start := apply(t, Snapshot{}, Item{Content: "build", Status: InProgress})
	added, err := start.Apply(Change{Revision: 1, Action: "add", Item: &Item{Content: " test "}}, epoch.Add(time.Minute))
	if err != nil || added.Revision != 2 || added.LastID != 2 || len(added.Tasks) != 2 ||
		added.Tasks[1].Content != "test" || added.Tasks[1].Status != Pending || !reflect.DeepEqual(start.Tasks[0], added.Tasks[0]) {
		t.Fatal(added, err)
	}
	block := Change{Revision: 2, Action: "update", Item: &Item{ID: 2, Status: Blocked, BlockedBy: []int{1}, BlockReason: "wait"}}
	blocked, err := added.Apply(block, epoch.Add(2*time.Minute))
	if err != nil || blocked.Tasks[1].Content != "test" || added.Tasks[1].Status != Pending {
		t.Fatal(blocked, err)
	}
	rename := Change{Revision: 3, Action: "update", Item: &Item{ID: 2, Content: "verify"}}
	renamed, err := blocked.Apply(rename, epoch.Add(3*time.Minute))
	if err != nil || renamed.Tasks[1].Content != "verify" || renamed.Tasks[1].Status != Blocked ||
		renamed.Tasks[1].BlockReason != "wait" || !slices.Equal(renamed.Tasks[1].BlockedBy, []int{1}) {
		t.Fatal(renamed, err)
	}
	rename.Revision = 4
	if same, err := renamed.Apply(rename, epoch.Add(time.Hour)); err != nil || !reflect.DeepEqual(same, renamed) {
		t.Fatal("identical update advanced the revision", same, err)
	}
	resume := Change{Action: "update", Revision: 4, Item: &Item{ID: 2, Status: InProgress}}
	reject(t, renamed, resume)
	done, err := renamed.Apply(Change{Action: "update", Revision: 4, Item: &Item{ID: 1, Status: Completed}}, epoch.Add(4*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	resume.Revision = 5
	next, err := done.Apply(resume, epoch.Add(5*time.Minute))
	if err != nil || next.Tasks[1].BlockReason != "" || len(next.Tasks[1].BlockedBy) != 0 || next.Tasks[1].Attempts != 1 ||
		next.Tasks[1].CreatedAt != added.Tasks[1].CreatedAt || next.Tasks[0].CompletedAt == nil {
		t.Fatal(next, err)
	}
}

func TestClearRestartsIDsButNotRevisions(t *testing.T) {
	s := apply(t, Snapshot{}, Item{Content: "done", Status: Completed}, Item{Content: "wait", Status: Blocked, BlockReason: "review"})
	reject(t, s, Change{Revision: 1, Action: "clear"})
	reject(t, s, Change{Revision: 1, Action: "clear", Cancel: []int{1, 2}})
	cleared, err := s.Apply(Change{Revision: 1, Action: "clear", Cancel: []int{2}}, epoch.Add(time.Minute))
	if err != nil || cleared.Revision != 2 || cleared.LastID != 0 || cleared.Tasks == nil || len(cleared.Tasks) != 0 || len(s.Tasks) != 2 {
		t.Fatal(cleared, err)
	}
	if again, err := cleared.Apply(Change{Revision: 2, Action: "clear"}, epoch); err != nil || !reflect.DeepEqual(again, cleared) {
		t.Fatal(again, err)
	}
	fresh := apply(t, cleared, Item{Content: "new", Status: InProgress})
	if fresh.Tasks[0].ID != 1 || fresh.Revision != 3 || fresh.Tasks[0].Attempts != 1 {
		t.Fatal(fresh)
	}
	reject(t, fresh, Change{Revision: 1, Action: "update", Item: &Item{ID: 1, Content: "old"}})
	oldEmpty := Snapshot{Revision: 7, LastID: 31, Tasks: []Task{}}
	if reset, err := oldEmpty.Apply(Change{Revision: 7, Action: "clear"}, epoch); err != nil || reset.LastID != 0 || reset.Revision != 8 {
		t.Fatal(reset, err)
	}
}

func TestInvalidPointChanges(t *testing.T) {
	s := apply(t, Snapshot{}, Item{Content: "build", Status: Pending})
	for _, change := range []Change{
		{Action: "other"}, {Action: "add"}, {Action: "add", Item: &Item{ID: 1, Content: "clone"}},
		{Action: "add", Item: &Item{Content: "test"}, Cancel: []int{1}},
		{Action: "add", Item: &Item{Content: "test"}, Tasks: []Item{}},
		{Action: "add", Item: &Item{Content: "test", Status: Blocked, BlockedBy: []int{2}}},
		{Action: "update", Item: &Item{ID: 1}}, {Action: "update", Item: &Item{Content: "no id"}},
		{Action: "update", Item: &Item{ID: 2, Content: "unknown"}},
		{Action: "update", Item: &Item{ID: 1, Status: Completed}},
		{Action: "clear", Item: &Item{ID: 1}, Cancel: []int{1}},
		{Tasks: []Item{}, Item: &Item{Content: "missing action"}, Cancel: []int{1}},
	} {
		change.Revision = 1
		reject(t, s, change)
	}
	full := apply(t, Snapshot{}, slices.Repeat([]Item{{Content: "item", Status: Pending}}, 30)...)
	reject(t, full, Change{Revision: 1, Action: "add", Item: &Item{Content: "one too many"}})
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
