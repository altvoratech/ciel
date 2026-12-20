// Package tasklist computes branch-local task snapshots. The session owns
// persistence and supplies the clock; replay needs no process-global state.
package tasklist

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Status string

const (
	Pending    Status = "pending"
	InProgress Status = "in_progress"
	Blocked    Status = "blocked"
	Completed  Status = "completed"
)

// Item contains only fields an agent can propose. ID zero requests a new task.
type Item struct {
	ID          int    `json:"id,omitempty"`
	Content     string `json:"content"`
	Status      Status `json:"status"`
	BlockedBy   []int  `json:"blockedBy,omitempty"`
	BlockReason string `json:"blockReason,omitempty"`
}

type Task struct {
	Item
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
	Attempts    int        `json:"attempts,omitempty"`
	StartedAt   *time.Time `json:"startedAt,omitempty"`
	CompletedAt *time.Time `json:"completedAt,omitempty"`
}

type Snapshot struct {
	Revision int    `json:"revision"`
	LastID   int    `json:"lastId"`
	Tasks    []Task `json:"tasks"`
}

// Change proposes the complete next list. Removing open work requires naming
// each cancelled task, even when clearing or replacing the entire plan.
type Change struct {
	Revision int    `json:"revision"`
	Tasks    []Item `json:"tasks"`
	Cancel   []int  `json:"cancel,omitempty"`
}

// Apply returns the original snapshot unchanged on error or an identical update.
func (s Snapshot) Apply(change Change, now time.Time) (Snapshot, error) {
	if change.Revision != s.Revision {
		return s, fmt.Errorf("stale task revision: expected %d", s.Revision)
	}
	if change.Tasks == nil || len(change.Tasks) > 30 {
		return s, errors.New("provide a list of at most 30 tasks")
	}
	previous := make(map[int]Task, len(s.Tasks))
	for _, task := range s.Tasks {
		previous[task.ID] = task
	}
	for _, id := range change.Cancel {
		task, ok := previous[id]
		if !ok || task.Status == Completed {
			return s, fmt.Errorf("cannot cancel task %d", id)
		}
		delete(previous, id)
	}
	now = now.UTC()
	next := Snapshot{Revision: s.Revision + 1, LastID: s.LastID, Tasks: make([]Task, len(change.Tasks))}
	changed := len(s.Tasks) != len(change.Tasks)
	for i, item := range change.Tasks {
		item.Content = strings.TrimSpace(item.Content)
		item.BlockReason = strings.TrimSpace(item.BlockReason)
		if err := item.validate(); err != nil {
			return s, fmt.Errorf("item %d: %w", i+1, err)
		}
		item.BlockedBy = slices.Clone(item.BlockedBy)
		slices.Sort(item.BlockedBy)
		old, exists := previous[item.ID]
		if item.ID == 0 {
			next.LastID++
			item.ID = next.LastID
			old.CreatedAt = now
		} else if !exists {
			return s, fmt.Errorf("unknown, cancelled or repeated task %d", item.ID)
		} else {
			delete(previous, item.ID)
			if !allowed(old.Status, item.Status) {
				return s, fmt.Errorf("task %d: cannot transition from %s to %s", item.ID, old.Status, item.Status)
			}
			if now.Before(old.UpdatedAt) {
				return s, fmt.Errorf("task %d: timestamp precedes last update", item.ID)
			}
		}
		if exists && old.Content == item.Content && old.Status == item.Status && old.BlockReason == item.BlockReason && slices.Equal(old.BlockedBy, item.BlockedBy) {
			next.Tasks[i] = old
			changed = changed || s.Tasks[i].ID != item.ID
			continue
		}
		changed = true
		task := Task{Item: item, CreatedAt: old.CreatedAt, UpdatedAt: now, StartedAt: old.StartedAt, CompletedAt: old.CompletedAt}
		task.Attempts = old.Attempts
		if item.Status == InProgress {
			if old.Status != InProgress {
				task.Attempts++
			}
			if task.StartedAt == nil {
				task.StartedAt = &now
			}
			task.CompletedAt = nil
		}
		if item.Status == Completed && old.Status != Completed {
			task.CompletedAt = &now
		}
		next.Tasks[i] = task
	}
	for _, task := range s.Tasks {
		if _, missing := previous[task.ID]; missing && task.Status != Completed {
			return s, fmt.Errorf("open task %d omitted: retain it or explicitly cancel it", task.ID)
		}
	}
	if !changed {
		return s, nil
	}
	if err := next.validateDependencies(s); err != nil {
		return s, err
	}
	return next, nil
}

func allowed(from, to Status) bool {
	if from == to || to == InProgress {
		return true
	}
	return to == Blocked && (from == Pending || from == InProgress) || from == InProgress && to == Completed
}

func (item Item) validate() error {
	for _, text := range []string{item.Content, item.BlockReason} {
		if utf8.RuneCountInString(text) > 240 || strings.ContainsFunc(text, func(r rune) bool {
			return unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp)
		}) {
			return errors.New("use single-line text of at most 240 characters")
		}
	}
	if item.Content == "" {
		return errors.New("provide non-blank content")
	}
	switch item.Status {
	case Pending, InProgress, Completed:
		if len(item.BlockedBy) != 0 || item.BlockReason != "" {
			return errors.New("only blocked tasks can have blockers")
		}
	case Blocked:
		if len(item.BlockedBy) == 0 && item.BlockReason == "" {
			return errors.New("provide a blocking reason or dependency")
		}
	default:
		return errors.New("unknown task status")
	}
	return nil
}

// Check the proposed graph as a whole, independent of display order. Keep
// resolved edges until explicit resumption; never start work automatically.
func (s Snapshot) validateDependencies(parent Snapshot) error {
	byID := make(map[int]Task, len(s.Tasks))
	for _, task := range s.Tasks {
		byID[task.ID] = task
	}
	for _, old := range parent.Tasks {
		if byID[old.ID].Status != InProgress {
			continue
		}
		for _, id := range old.BlockedBy {
			if byID[id].Status != Completed {
				return fmt.Errorf("task %d still depends on %d", old.ID, id)
			}
		}
	}
	visiting, done := map[int]bool{}, map[int]bool{}
	var visit func(int) error
	visit = func(id int) error {
		if visiting[id] {
			return fmt.Errorf("cyclic dependency at task %d", id)
		}
		if done[id] {
			return nil
		}
		task, ok := byID[id]
		if !ok {
			return fmt.Errorf("unknown dependency %d", id)
		}
		visiting[id] = true
		for i, dep := range task.BlockedBy {
			if i > 0 && dep == task.BlockedBy[i-1] {
				return fmt.Errorf("repeated dependency %d", dep)
			}
			if err := visit(dep); err != nil {
				return err
			}
		}
		visiting[id], done[id] = false, true
		return nil
	}
	for _, task := range s.Tasks {
		if err := visit(task.ID); err != nil {
			return err
		}
	}
	return nil
}
