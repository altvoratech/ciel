package approval

import (
	"context"
	"slices"
	"sync"

	"github.com/altvoratech/ciel/internal/policy"
)

// Entry is the refusal log. One-shot approvals are never replayed.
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
	Branch  Branch      `json:"branch"`
	Parent  string      `json:"parent"`
	Revoke  string      `json:"revoke"`
}

type Result struct {
	ID        uint64           `json:"id"`
	Status    string           `json:"status"`
	Findings  []policy.Finding `json:"findings,omitempty"`
	Entry     *Entry           `json:"entry,omitempty"`
	Directory string           `json:"directory,omitempty"`
	Grants    []Grant          `json:"grants,omitempty"`
}

type review struct {
	id        uint64
	call      policy.Call
	findings  []policy.Finding
	branch    Branch
	directory string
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
		case "approve", grantAnswer:
			if req.Answer == grantAnswer && r.directory == "" {
				return result
			}
			// A path may have been retargeted while the dialog was open.
			current := policy.Evaluate(ctx, r.call)
			if !slices.Equal(current, r.findings) || ctx.Err() != nil {
				result.Status = "changed"
			} else if req.Answer == "approve" {
				result.Status = "approved"
			} else if policy.WriteDirectory(r.call, current) == r.directory {
				grant, err := r.branch.create(ctx, req.Parent, r.directory)
				if err != nil {
					result.Status = "unavailable"
					return result
				}
				result.Status, result.Grants = "granted", []Grant{grant}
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
	case "permissions", "revoke":
		if (req.Type == "revoke") != (req.Revoke != "") {
			return result
		}
		grants, err := req.Branch.active(ctx, "", req.Revoke)
		if err == nil {
			result.Status, result.Grants = req.Type, grants
		}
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
		if req.Branch.validFor(req.Call) {
			result.Directory = policy.WriteDirectory(req.Call, result.Findings)
			if result.Directory != "" {
				grants, err := req.Branch.active(ctx, result.Directory, "")
				if err != nil {
					result.Status = "unavailable"
					return result
				}
				if len(grants) > 0 {
					result.Status, result.Grants = "reused", grants
					return result
				}
			}
		}
		g.pending = &review{id: req.ID, call: req.Call, findings: result.Findings, branch: req.Branch, directory: result.Directory}
	}
	return result
}
