package metrics

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestTaskTimeline(t *testing.T) {
	var state State
	var events []Event
	stamps := map[int]int64{}
	add := func(message string) {
		t.Helper()
		var input Input
		input.Type = "message"
		if err := json.Unmarshal([]byte(message), &input.Message); err != nil {
			t.Fatal(err)
		}
		seq := len(stamps) + 1
		stamps[seq] = int64(seq * 1000)
		next, batch := state.Project("secret", seq, &input)
		state = next
		events = append(events, batch...)
	}
	plan := func(revision int, status string) {
		add(fmt.Sprintf(`{"role":"toolResult","toolName":"tasklist","details":{"revision":%d,"lastId":1,"tasks":[{"id":1,"content":"secret","blockReason":"secret","status":%q,"updatedAt":"2026-01-01T00:00:0%dZ"}]}}`, revision, status, revision))
	}
	const step = `{"role":"assistant","model":"secret-one","stopReason":"toolUse","durationMs":10}`
	const stop = `{"role":"assistant","model":"secret-two","stopReason":"stop","durationMs":5}`
	const user = `{"role":"user"}`
	add(user)
	plan(1, "in_progress")
	add(step)
	plan(1, "in_progress") // query, not progress
	add(step)
	add(`{"role":"toolResult","toolName":"codemode","durationMs":15,"nestedCalls":{"calls":[{"name":"read","status":"error","durationMs":12}]}}`)
	add(step)
	add(step)
	add(step)
	plan(2, "blocked")
	add(stop)
	add(user)
	plan(3, "in_progress")
	add(`{"role":"assistant","model":"secret-two","stopReason":"error"}`)
	add(step)
	plan(4, "completed")
	plan(5, "in_progress")
	add(stop)
	add(`{"role":"toolResult","toolName":"tasklist","details":{"revision":6,"lastId":1,"tasks":[]}}`)
	report := Summarize("secret", false, events)
	report.Tasks = TaskStatsFor(events, stamps, 20000)
	raw, err := json.Marshal(report)
	if err != nil || bytes.Contains(raw, []byte("secret")) || len(report.Tasks) != 1 {
		t.Fatal("unexpected report or leaked content", err)
	}
	var signals []string
	for _, event := range events {
		if strings.HasPrefix(event.Kind, "task.") {
			signals = append(signals, event.Kind)
		}
	}
	if !slices.Equal(signals, []string{"task.started", "task.stalled", "task.blocked", "task.unresolved", "task.resumed", "task.completed", "task.reopened", "task.unresolved", "task.cancelled"}) {
		t.Fatal(signals)
	}
	s := report.Tasks[0]
	one := s.Models[fingerprint("\x00secret-one")]
	two := s.Models[fingerprint("\x00secret-two")]
	if one == nil || two == nil || one.ToolMs != 15 || one.Tools != 2 || two.Requests != 2 || two.Failures != 1 {
		t.Fatalf("unexpected model attribution: %+v, %+v", one, two)
	}
	if s.ElapsedMs != 16000 || s.ActiveMs != 13000 || s.BlockedMs != 3000 || s.Turns != 2 || s.Attempts != 3 ||
		s.Tools != 2 || s.Failures != 2 || s.Retries != 1 || s.Requests != 8 || s.ModelMs != 65 || s.ToolMs != 15 ||
		len(s.Models) != 2 || s.Status != "cancelled" {
		t.Fatalf("unexpected task metrics: %+v", s)
	}
}

func TestClearSeparatesReusedTaskIDs(t *testing.T) {
	var state State
	var events []Event
	stamps := map[int]int64{}
	for i, details := range []string{
		`{"revision":1,"lastId":1,"tasks":[{"id":1,"status":"in_progress","updatedAt":"2026-01-01T00:00:01Z"}]}`,
		"", `{"revision":2,"lastId":0,"tasks":[]}`, `{"revision":2,"lastId":0,"tasks":[]}`,
		`{"revision":3,"lastId":1,"tasks":[{"id":1,"status":"in_progress","updatedAt":"2026-01-01T00:00:05Z"}]}`,
		"", `{"revision":4,"lastId":1,"tasks":[{"id":1,"status":"completed","updatedAt":"2026-01-01T00:00:07Z"}]}`,
	} {
		var in Input
		in.Type = "message"
		if details == "" {
			in.Message.Role = "assistant"
		} else {
			in.Message.Role, in.Message.ToolName = "toolResult", "tasklist"
			in.Message.Details = json.RawMessage(details)
		}
		stamps[i+1] = int64(i+1) * 1000
		var batch []Event
		state, batch = state.Project("session", i+1, &in)
		events = append(events, batch...)
	}
	stats := TaskStatsFor(events, stamps, 7000)
	if len(stats) != 2 || stats[0].Status != "cancelled" || stats[1].Status != "completed" {
		t.Fatal(stats)
	}
	for i, task := range stats {
		if task.ID != 1 || task.List != i+1 || task.Attempts != 1 || task.Requests != 1 || task.ActiveMs != 2000 {
			t.Fatal(stats)
		}
	}
}

func TestTaskProjectionRejectsInvalidOrFailedSnapshots(t *testing.T) {
	var input Input
	input.Type = "message"
	input.Message.Role, input.Message.ToolName = "toolResult", "tasklist"
	for _, raw := range []string{
		`{"tasks":[{"status":"blocked"}]}`,
		`{"revision":1,"lastId":1,"tasks":[{"id":1,"status":"secret","updatedAt":"2026-01-01T00:00:00Z"}]}`,
		`{"revision":1,"lastId":1,"tasks":[{"id":1,"status":"blocked","updatedAt":"2026-01-01T00:00:00Z"},{"id":1,"status":"blocked","updatedAt":"2026-01-01T00:00:00Z"}]}`,
	} {
		input.Message.Details = json.RawMessage(raw)
		if s, events := (State{}).Project("id", 1, &input); s.plan != nil || len(events) != 1 {
			t.Fatal(events)
		}
	}
	input.Message.IsError = true
	input.Message.Details = json.RawMessage(`{"revision":1,"lastId":1,"tasks":[]}`)
	if s, _ := (State{}).Project("id", 1, &input); s.plan != nil {
		t.Fatal("failed update replaced plan")
	}
}
