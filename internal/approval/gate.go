package approval

import (
	"context"
	"slices"
	"sync"

	"github.com/altvoratech/ciel/internal/policy"
)

// Entry is the durable part of a decision. Approval never appears in history.
type Entry struct {
	IDs      []string `json:"ids"`
	Refused  bool     `json:"refused"`
	Explicit bool     `json:"explicit"`
}

type Request struct {
	ID      uint64      `json:"id"`
	Type    string      `json:"type"`
	Call    policy.Call `json:"call"`
	History []Entry     `json:"history"`
	Ticket  uint64      `json:"ticket"`
	Answer  string      `json:"answer"`
	Reopen  string      `json:"reopen"`
}

type Result struct {
	ID       uint64           `json:"id"`
	Status   string           `json:"status"`
	Findings []policy.Finding `json:"findings,omitempty"`
	Entry    *Entry           `json:"entry,omitempty"`
}

type review struct {
	id       uint64
	call     policy.Call
	findings []policy.Finding
}

// Gate belongs to one branch generation. The runtime serializes dialogs, and
// supplies the active branch's entries after the previous decision is durable.
type Gate struct {
	mu      sync.Mutex
	last    uint64
	pending *review
}

func (g *Gate) Handle(ctx context.Context, req Request) Result {
	g.mu.Lock()
	defer g.mu.Unlock()
	result := Result{ID: req.ID, Status: "invalid"}
	if req.ID <= g.last || ctx.Err() != nil {
		return result
	}
	g.last = req.ID
	if req.Type == "answer" {
		r := g.pending
		if r == nil || r.id != req.Ticket {
			return result
		}
		g.pending = nil
		switch req.Answer {
		case "approve":
			// A path may have been retargeted while the dialog was open.
			if current := policy.Evaluate(ctx, r.call); slices.Equal(current, r.findings) && ctx.Err() == nil {
				result.Status = "approved"
			} else {
				result.Status = "changed"
			}
		case "refuse":
			entry := &Entry{Refused: true, Explicit: true}
			for _, f := range r.findings {
				entry.IDs = append(entry.IDs, f.ID)
			}
			result.Status, result.Entry = "refused", entry
		case "cancel":
			result.Status = "cancelled"
		}
		return result
	}
	// A new request supersedes a dialog abandoned by its client.
	g.pending = nil
	blocked := make(map[string]bool)
	for _, entry := range req.History {
		for _, id := range entry.IDs {
			if entry.Refused {
				blocked[id] = entry.Explicit
			} else {
				delete(blocked, id)
			}
		}
	}
	switch req.Type {
	case "reopen":
		result.Status = "missing"
		if _, ok := blocked[req.Reopen]; ok {
			result.Status = "reopened"
			result.Entry = &Entry{IDs: []string{req.Reopen}}
		}
	case "evaluate":
		result.Findings = policy.Evaluate(ctx, req.Call)
		if len(result.Findings) == 0 {
			result.Status = string(policy.Allow)
			return result
		}
		result.Status = string(result.Findings[0].Outcome)
		if result.Findings[0].Outcome == policy.Deny {
			return result
		}
		for _, f := range result.Findings {
			if explicit, ok := blocked[f.ID]; ok {
				result.Status = "prior"
				if explicit {
					result.Status = "prior-refusal"
				}
				return result
			}
		}
		g.pending = &review{req.ID, req.Call, result.Findings}
	}
	return result
}
