package server

import (
	"encoding/json"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

func short(s string, n int) string {
	// The web schema counts UTF-16 code units, including surrogate pairs.
	for i, r := range s {
		n--
		if r > 0xffff {
			n--
		}
		if n < 0 {
			return s[:i]
		}
	}
	return s
}

var secretKey = regexp.MustCompile(`(?i)^(authorization|password|secret|api[_-]?key|access[_-]?token)$`)

// Same projection as web/contract/persisted-event.mjs: the panel and the
// snapshot keep arguments, but hide credentials and cut long contents.
func persisted(key string, v any) any {
	if secretKey.MatchString(key) {
		return "[oculto]"
	}
	switch v := v.(type) {
	case object:
		out := make(object, len(v))
		for k, item := range v {
			out[k] = persisted(k, item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = persisted("", item)
		}
		return out
	case string:
		if len(v) <= 2048 {
			return v
		}
		cut := 2048
		for cut > 0 && !utf8.RuneStart(v[cut]) {
			cut--
		}
		return fmt.Sprintf("%s… [%d bytes no original]", v[:cut], len(v))
	}
	return v
}

// One stderr line per normalized event, without deltas, for the terminal
// that started the server.
func logEvent(e event) {
	chat, _ := e["chat"].(string)
	line := fmt.Sprintf("%.8s %s", chat, e["type"])
	switch e["type"] {
	case "turn_start":
		line += fmt.Sprintf(" %s %q", e["model"], short(fmt.Sprint(e["prompt"]), 80))
	case "tool_start", "approval_request":
		name := e["name"]
		if name == nil {
			name = e["tool"]
		}
		raw, _ := json.Marshal(e["input"])
		line += fmt.Sprintf(" %v %s", name, short(string(raw), 160))
	case "tool_end":
		line += fmt.Sprintf(" %v %vms error=%v", e["name"], e["ms"], e["isError"])
		if d, ok := e["detail"]; ok {
			line += fmt.Sprintf(" %q", d)
		}
	case "approval_decision":
		line += fmt.Sprintf(" %v %v by=%v", e["tool"], e["outcome"], e["by"])
	case "turn_end":
		line += fmt.Sprintf(" %v %vms", e["outcome"], e["ms"])
	case "turn_error", "provider_error", "provider_retry", "session_compact":
		raw, _ := json.Marshal(e)
		line += " " + short(string(raw), 240)
	default:
		return
	}
	log.Print(line)
}

func dialogTool(title string) string {
	first, _, _ := strings.Cut(title, "\n")
	var name string
	if json.Unmarshal([]byte(first), &name) != nil || name == "" {
		return "ferramenta"
	}
	return name
}

type message struct {
	Role, Provider, Model, StopReason, ToolName, ToolCallID string
	Content                                                 json.RawMessage
	IsError                                                 bool
	Usage                                                   struct {
		Input, Output, CacheRead, CacheWrite, TotalTokens int
		Cost                                              struct{ Total float64 }
	}
}
type row struct {
	Role   string   `json:"role"`
	Text   string   `json:"text"`
	Tools  []string `json:"tools,omitempty"`
	Errors []object `json:"toolErrors,omitempty"`
}

func (m message) project() (row, []string) {
	r := row{Role: m.Role}
	var blocks []struct{ Type, Text, Name, ID string }
	if json.Unmarshal(m.Content, &blocks) != nil {
		_ = json.Unmarshal(m.Content, &r.Text)
		return r, nil
	}
	var ids, parts []string
	for _, b := range blocks {
		switch b.Type {
		case "text":
			parts = append(parts, b.Text)
		case "toolCall":
			r.Tools = append(r.Tools, b.Name)
			ids = append(ids, b.ID)
		}
	}
	r.Text = strings.Join(parts, "\n")
	return r, ids
}

func transcript(raw []byte) []row {
	var data struct{ Messages []message }
	out := []row{}
	if json.Unmarshal(raw, &data) != nil {
		return out
	}
	owners := map[string]int{}
	for _, m := range data.Messages {
		switch m.Role {
		case "user", "assistant":
			r, ids := m.project()
			for _, id := range ids {
				owners[id] = len(out)
			}
			out = append(out, r)
		case "toolResult":
			if i, ok := owners[m.ToolCallID]; ok && m.IsError {
				r, _ := m.project()
				out[i].Errors = append(out[i].Errors, object{"name": m.ToolName, "detail": short(r.Text, 240)})
			}
		}
	}
	return out
}

type call struct {
	name, parent string
	input        object
	start        time.Time
}

func (t *turn) startTool(id string, tool *call) {
	if !tool.start.IsZero() {
		return
	}
	tool.start = time.Now()
	e := event{"name": tool.name, "toolCallId": id, "input": tool.input}
	if tool.parent != "" {
		e["parentToolCallId"] = tool.parent
	}
	t.emit("tool_start", e)
}

func (t *turn) endTool(id string, tool *call, failed bool, detail string) {
	// Invalid arguments and early blocks may never reach the policy callback.
	t.startTool(id, tool)
	e := event{"name": tool.name, "toolCallId": id, "isError": failed, "ms": time.Since(tool.start).Milliseconds()}
	if tool.parent != "" {
		e["parentToolCallId"] = tool.parent
	}
	if failed && detail != "" {
		e["detail"] = short(detail, 240)
	}
	t.emit("tool_end", e)
	delete(t.tools, id)
}

// Prompt writes one complete RPC record per call. Only projected fields cross HTTP.
func (t *turn) Write(raw []byte) (int, error) {
	var r struct {
		Type, Method, Title, ID, ToolName, ToolCallID, ParentToolCallID, Preview, Text, Reason, ErrorMessage, FinalError string
		Args                                                                                                             json.RawMessage
		Options                                                                                                          []string
		Status, Timeout, Bytes, Attempt, MaxAttempts, DelayMs                                                            int
		Success, IsError, Aborted                                                                                        bool
		Message, Result                                                                                                  json.RawMessage
		AssistantMessageEvent                                                                                            struct{ Type, Delta string }
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return 0, err
	}
	switch r.Type {
	case "provider_error":
		t.emit("provider_error", event{"status": r.Status})
	case "ciel_system_prompt":
		t.emit("system_prompt", event{"bytes": r.Bytes, "preview": r.Preview})
	case "ciel_status":
		t.emit("assistant_text", event{"text": r.Text, "stopReason": "stop"})
	case "message_update":
		e := r.AssistantMessageEvent
		if e.Type == "text_delta" || e.Type == "thinking_delta" {
			t.emit(e.Type, event{"delta": e.Delta})
		}
	case "message_end":
		var m message
		if err := json.Unmarshal(r.Message, &m); err != nil {
			return 0, err
		}
		if m.Role == "assistant" {
			u := m.Usage
			t.emit("usage", event{"input": u.Input, "output": u.Output, "totalTokens": u.TotalTokens, "cacheRead": u.CacheRead, "cacheWrite": u.CacheWrite, "costTotal": u.Cost.Total})
			row, _ := m.project()
			if row.Text != "" {
				t.emit("assistant_text", event{"text": row.Text, "model": m.Provider + "/" + m.Model, "stopReason": m.StopReason})
			}
		}
	case "extension_ui_request":
		if r.Method == "select" && slices.Equal(r.Options, []string{"Negar", "Permitir"}) {
			t.review(r.ID, r.Title, r.Timeout)
		}
	case "tool_execution_start", "ciel_tool_checked", "tool_execution_end":
		tool := t.tools[r.ToolCallID]
		if tool == nil {
			tool = &call{name: r.ToolName, parent: r.ParentToolCallID, input: object{}}
			t.tools[r.ToolCallID] = tool
		}
		if len(r.Args) > 0 && r.Args[0] == '{' {
			var args object
			if json.Unmarshal(r.Args, &args) == nil {
				tool.input = args
			}
		}
		if r.Type == "ciel_tool_checked" {
			t.startTool(r.ToolCallID, tool)
		}
		if r.Type == "tool_execution_end" {
			detail := ""
			if r.IsError {
				var msg message
				_ = json.Unmarshal(r.Result, &msg)
				result, _ := msg.project()
				detail = result.Text
			}
			t.endTool(r.ToolCallID, tool, r.IsError, detail)
		}
	case "auto_retry_start":
		t.emit("provider_retry", event{"phase": "start", "attempt": r.Attempt, "maxAttempts": r.MaxAttempts, "delayMs": r.DelayMs, "error": r.ErrorMessage})
	case "auto_retry_end":
		t.emit("provider_retry", event{"phase": "end", "attempt": r.Attempt, "success": r.Success, "error": r.FinalError})
	case "auto_compaction_start":
		t.compaction = r.Reason
	case "auto_compaction_end":
		phase := "end"
		if r.ErrorMessage != "" {
			phase = "failed"
		}
		t.emit("session_compact", event{"phase": phase, "reason": t.compaction, "error": r.ErrorMessage, "aborted": r.Aborted})
	}
	return len(raw), nil
}
