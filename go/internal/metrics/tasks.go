package metrics

import (
	"encoding/json"
	"time"

	"github.com/altvoratech/ciel/internal/tasklist"
)

// Shared by descendants until a new snapshot replaces it. Never retain text.
type planState struct {
	revision int
	items    []observedTask
}

type observedTask struct {
	id         int
	status     tasklist.Status
	updated    time.Time
	turn, step int
}

func (p *planState) find(id int) observedTask {
	if p != nil {
		for _, item := range p.items {
			if item.id == id {
				return item
			}
		}
	}
	return observedTask{}
}

func signal(e Event, item observedTask, kind string) Event {
	return Event{Entry: e.Entry, Turn: e.Turn, Request: e.Request, Kind: "task." + kind, Task: item.id, Status: string(item.status)}
}

func (s State) observePlan(e Event, raw json.RawMessage) (*planState, []Event) {
	events := []Event{e}
	var snapshot tasklist.Snapshot
	if json.Unmarshal(raw, &snapshot) != nil || snapshot.Tasks == nil || len(snapshot.Tasks) > 30 || snapshot.Revision < 1 ||
		s.plan != nil && snapshot.Revision <= s.plan.revision {
		return s.plan, events
	}
	next := &planState{revision: snapshot.Revision}
	for _, task := range snapshot.Tasks {
		if task.ID < 1 || task.ID > snapshot.LastID || next.find(task.ID).id != 0 || task.UpdatedAt.IsZero() {
			return s.plan, events[:1]
		}
		old := s.plan.find(task.ID)
		kind := "created"
		switch task.Status {
		case tasklist.Blocked:
			kind = "blocked"
		case tasklist.Completed:
			kind = "completed"
		case tasklist.InProgress:
			kind = "started"
			if old.status == tasklist.Blocked {
				kind = "resumed"
			} else if old.status == tasklist.Completed {
				kind = "reopened"
			}
		case tasklist.Pending:
		default:
			return s.plan, events[:1]
		}
		if old.status == task.Status {
			if old.updated.Equal(task.UpdatedAt) {
				next.items = append(next.items, old)
				continue
			}
			kind = "updated"
		}
		item := observedTask{task.ID, task.Status, task.UpdatedAt, s.turn, s.steps}
		next.items = append(next.items, item)
		events = append(events, signal(e, item, kind))
	}
	if s.plan != nil {
		for _, old := range s.plan.items {
			if next.find(old.id).id == 0 && old.status != tasklist.Completed {
				events = append(events, signal(e, old, "cancelled"))
			}
		}
	}
	if snapshot.LastID == 0 && len(snapshot.Tasks) == 0 {
		events = append(events, Event{Entry: e.Entry, Turn: e.Turn, Request: e.Request, Kind: "task.cleared"})
	}
	return next, events
}

func (s State) observeModel(e Event) (State, []Event) {
	events := []Event{e}
	if s.plan != nil {
		for _, item := range s.plan.items {
			steps := s.steps
			if item.turn == s.turn {
				steps -= item.step
			}
			// The following request observes the previous round's tool results.
			if item.status == tasklist.InProgress && steps == 3 && e.RetryOf == 0 {
				events = append(events, signal(e, item, "stalled"))
			}
			if item.status != tasklist.Completed && e.Status == "stop" {
				events = append(events, signal(e, item, "unresolved"))
			}
		}
	}
	if e.Status == "toolUse" {
		s.steps++
	}
	return s, events
}

type Work struct {
	Requests int     `json:"requests"`
	Retries  int     `json:"retries"`
	Tools    int     `json:"tools"`
	Failures int     `json:"failures"`
	ModelMs  float64 `json:"modelMs"`
	ToolMs   float64 `json:"toolMs"`
}

type TaskStats struct {
	List      int              `json:"list"`
	ID        int              `json:"id"`
	Status    string           `json:"status"`
	Attempts  int              `json:"attempts"`
	Turns     int              `json:"turns"`
	ElapsedMs int64            `json:"elapsedMs"`
	ActiveMs  int64            `json:"activeMs"`
	BlockedMs int64            `json:"blockedMs"`
	Models    map[string]*Work `json:"models,omitempty"`
	Work
}

func (w *Work) count(e Event, nested bool) {
	if e.Kind == "model" {
		w.Requests++
		w.ModelMs += e.DurationMs
		if e.RetryOf != 0 {
			w.Retries++
		}
	} else {
		w.Tools++
		if !nested {
			w.ToolMs += e.DurationMs
		}
	}
	if e.Status == "error" || e.Status == "unfinished" {
		w.Failures++
	}
}

// TaskStatsFor follows one lineage. IDs are local to each list on that branch.
func TaskStatsFor(events []Event, stamps map[int]int64, end int64) []TaskStats {
	type tracker struct {
		index int
		since int64
	}
	var result []TaskStats
	list := 1
	open := map[int]tracker{}
	indices := map[int]int{}
	lastTurn := map[int]int{}
	accrue := func(t tracker, at int64) {
		stats := &result[t.index]
		elapsed := max(0, at-t.since)
		stats.ElapsedMs += elapsed
		switch stats.Status {
		case "in_progress":
			stats.ActiveMs += elapsed
		case "blocked":
			stats.BlockedMs += elapsed
		}
	}
	model := ""
	lastToolEntry := 0
	for _, e := range events {
		at, onBranch := stamps[e.Entry]
		if !onBranch {
			continue
		}
		switch e.Kind {
		case "task.cleared":
			// Cancellations precede this boundary and have closed the old timers.
			list++
			clear(indices)
			clear(lastTurn)
		case "task.started", "task.created", "task.blocked", "task.resumed", "task.completed", "task.reopened", "task.cancelled", "task.updated":
			index, seen := indices[e.Task]
			if !seen {
				index = len(result)
				indices[e.Task] = index
				result = append(result, TaskStats{List: list, ID: e.Task})
			}
			t, running := open[e.Task]
			if running {
				accrue(t, at)
			}
			stats := &result[index]
			if e.Status == "in_progress" && stats.Status != "in_progress" {
				stats.Attempts++
			}
			stats.Status = e.Status
			if e.Kind == "task.cancelled" {
				stats.Status = "cancelled"
			}
			if stats.Status == "completed" || stats.Status == "cancelled" {
				delete(open, e.Task)
			} else {
				open[e.Task] = tracker{index, at}
			}
		case "model", "tool":
			// The enclosing tool precedes its children in the same JSONL entry,
			// even when the recording has no toolCallId to populate ParentCall.
			nested := e.Entry == lastToolEntry
			if e.Kind == "model" {
				model = e.Model
			} else {
				lastToolEntry = e.Entry
				if e.Tool == "tasklist" {
					continue
				}
			}
			for id, t := range open {
				stats := &result[t.index]
				if stats.Status != "in_progress" {
					continue
				}
				if e.Turn != lastTurn[id] {
					stats.Turns++
					lastTurn[id] = e.Turn
				}
				stats.Work.count(e, nested)
				if model != "" && e.Request != 0 {
					if stats.Models == nil {
						stats.Models = map[string]*Work{}
					}
					if stats.Models[model] == nil {
						stats.Models[model] = &Work{}
					}
					stats.Models[model].count(e, nested)
				}
			}
		}
	}
	for _, t := range open {
		accrue(t, end)
	}
	return result
}
