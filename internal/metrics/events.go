package metrics

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
)

// Input decodes only the fields needed from a session entry. Custom data is arbitrary JSON.
type Input struct {
	Type, CustomType, Provider, Model string
	Usage                             Usage
	Data                              json.RawMessage
	Message                           struct {
		Role, Provider, Model, ResponseModel, StopReason string
		ToolName, ToolCallID                             string
		IsError                                          bool
		DurationMs                                       float64
		Usage                                            Usage
		Details                                          json.RawMessage
		NestedCalls                                      struct {
			Calls []struct {
				ID, Name, Status string
				DurationMs       float64
			}
		}
	}
}

type Usage struct {
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
	Cost       struct {
		Total float64 `json:"total"`
	} `json:"cost"`
}

type Event struct {
	Entry      int     `json:"entry"`
	Turn       int     `json:"turn,omitempty"`
	Request    int     `json:"request,omitempty"`
	RetryOf    int     `json:"retryOf,omitempty"`
	Kind       string  `json:"kind"`
	Model      string  `json:"model,omitempty"`
	Tool       string  `json:"tool,omitempty"`
	Call       string  `json:"call,omitempty"`
	ParentCall string  `json:"parentCall,omitempty"`
	Task       int     `json:"task,omitempty"`
	Tokens     int64   `json:"tokens,omitempty"`
	Status     string  `json:"status,omitempty"`
	DurationMs float64 `json:"durationMs,omitempty"`
	Usage      *Usage  `json:"usage,omitempty"`
}

// State is inherited from the parent entry, not from the preceding line of the file.
type State struct {
	turn, request int
	failed        bool
	plan          *planState
	steps         int
}

func fingerprint(value string) string {
	if value == "" {
		return ""
	}
	hash := sha256.Sum256([]byte(value))
	return fmt.Sprintf("%x", hash[:12])
}

func known(value string, names ...string) string {
	if slices.Contains(names, value) {
		return value
	}
	return "other"
}

func toolName(name string) string {
	return known(name, "read", "write", "edit", "grep", "ls", "find", "bash", "powershell",
		"secure_sudo", "codemode", "ciel_consulta", "ciel_skill_search", "ciel_map", "ciel_delegate", "subagent", "ask_question", "tasklist",
		"ciel_history", "ciel_metrics", "reload_runtime")
}

// CallID correlates a raw tool call with its session-scoped, opaque metric ID.
func CallID(session, id string) string {
	if id == "" {
		return ""
	}
	return fingerprint(session + "\x00" + id)
}

// Project emits only counters, fixed vocabulary and opaque identifiers. No free-form errors or arguments.
func (s State) Project(session string, seq int, in *Input) (State, []Event) {
	e := Event{Entry: seq, Turn: s.turn, Request: s.request}
	switch in.Type {
	case "message":
		m := &in.Message
		switch m.Role {
		case "user":
			return State{turn: seq, plan: s.plan}, nil
		case "assistant":
			if s.failed {
				e.RetryOf = s.request
			}
			s.request, s.failed = seq, m.StopReason == "error"
			e.Kind, e.Request, e.DurationMs = "model", seq, m.DurationMs
			e.Status = known(m.StopReason, "stop", "length", "toolUse", "error", "aborted", "pending", "deferred")
			model := m.ResponseModel
			if model == "" {
				model = m.Model
			}
			e.Model = fingerprint(m.Provider + "\x00" + model)
			e.Usage = &m.Usage
			return s.observeModel(e)
		case "toolResult":
			e.Kind, e.Tool, e.Call = "tool", toolName(m.ToolName), CallID(session, m.ToolCallID)
			e.Status, e.DurationMs = "ok", m.DurationMs
			if m.IsError {
				e.Status = "error"
			}
			if m.Usage != (Usage{}) {
				e.Usage = &m.Usage
			}
			events := []Event{e}
			if e.Tool == "tasklist" && !m.IsError {
				s.plan, events = s.observePlan(e, m.Details)
			}
			if e.Tool == "ciel_delegate" || e.Tool == "subagent" {
				var batch struct {
					Tasks []struct {
						Status     string
						DurationMs float64
						Tokens     int64
					}
				}
				// Only the enclosing tool carries usage. Child answers stay in the JSONL.
				if json.Unmarshal(m.Details, &batch) == nil {
					for index, task := range batch.Tasks {
						events = append(events, Event{
							Entry: seq, Turn: s.turn, Request: s.request, Kind: "subagent", ParentCall: e.Call,
							Task: index + 1, Tokens: task.Tokens,
							Status: known(task.Status, "ok", "error", "timeout", "cancelled", "budget"), DurationMs: task.DurationMs,
						})
					}
				}
			}
			for _, child := range m.NestedCalls.Calls {
				events = append(events, Event{
					Entry: seq, Turn: s.turn, Request: s.request, Kind: "tool", Tool: toolName(child.Name),
					Call: CallID(session, child.ID), ParentCall: e.Call, Status: known(child.Status, "ok", "error", "unfinished"),
					DurationMs: child.DurationMs,
				})
			}
			return s, events
		default:
			return s, nil
		}
	case "custom":
		if in.CustomType != "ciel-aprovacao" && in.CustomType != "ciel-decisao" {
			return s, nil
		}
		var d struct {
			Tool, ToolCallID, ParentToolCallID, Status string
			Refused                                    *bool
		}
		if json.Unmarshal(in.Data, &d) != nil {
			return s, nil
		}
		e.Kind = "decision"
		e.Status = known(d.Status, "approved", "granted", "reused", "revoked", "refused", "deny", "prior", "prior-refusal", "no-ui", "cancelled", "unavailable", "changed", "approval-requested", "approval-terminal-mounted", "approval-rpc-emitted", "approval-timeout")
		if d.Status == "" && d.Refused != nil && !*d.Refused {
			e.Status = "reopened"
		} else if e.Status != "revoked" {
			e.Tool, e.Call, e.ParentCall = toolName(d.Tool), CallID(session, d.ToolCallID), CallID(session, d.ParentToolCallID)
		}
	case "compaction", "branch_summary", "usage":
		e.Kind, e.Usage = in.Type, &in.Usage
		if in.Type == "usage" {
			e.Model = fingerprint(in.Provider + "\x00" + in.Model)
		}
	default:
		return s, nil
	}
	return s, []Event{e}
}

type Report struct {
	Session   string         `json:"session"`
	Partial   bool           `json:"partial"`
	Requests  int            `json:"requests"`
	Retries   int            `json:"retries"`
	Tools     int            `json:"tools"`
	Errors    int            `json:"errors"`
	ModelMs   float64        `json:"modelMs"`
	Usage     Usage          `json:"usage"`
	Decisions map[string]int `json:"decisions"`
	Events    []Event        `json:"events"`
	Tasks     []TaskStats    `json:"tasks,omitempty"`
}

func Summarize(session string, partial bool, events []Event) Report {
	r := Report{Session: fingerprint(session), Partial: partial, Events: events, Decisions: make(map[string]int)}
	for _, e := range events {
		switch e.Kind {
		case "model":
			r.Requests++
			r.ModelMs += e.DurationMs
			if e.RetryOf != 0 {
				r.Retries++
			}
		case "tool":
			r.Tools++
		case "decision":
			r.Decisions[e.Status]++
		}
		if e.Status == "error" {
			r.Errors++
		}
		if u := e.Usage; u != nil {
			r.Usage.Input += u.Input
			r.Usage.Output += u.Output
			r.Usage.CacheRead += u.CacheRead
			r.Usage.CacheWrite += u.CacheWrite
			r.Usage.Cost.Total += u.Cost.Total
		}
	}
	return r
}
