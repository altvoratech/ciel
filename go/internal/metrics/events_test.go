package metrics

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestReportPrivacy(t *testing.T) {
	lines := []string{
		`{"type":"message","message":{"role":"user","content":"secret-prompt"}}`,
		`{"type":"message","message":{"role":"assistant","model":"secret-model","provider":"secret-provider","stopReason":"error","durationMs":3.5,"errorMessage":"secret-error","usage":{"input":3,"cost":{"total":0.5}}}}`,
		`{"type":"message","message":{"role":"assistant","responseModel":"secret-model","provider":"secret-provider","durationMs":2,"stopReason":"toolUse","content":[{"type":"toolCall","id":"secret-call","arguments":{"password":"secret"}}]}}`,
		`{"type":"custom","customType":"ciel-decisao","data":{"toolCallId":"secret-call","tool":"secret-plugin","status":"approved","rules":[{"rule":"secret-rule"}]}}`,
		`{"type":"message","message":{"role":"toolResult","toolCallId":"secret-call","toolName":"secret-plugin","content":"secret-data","details":{"apiKey":"secret"}}}`,
		`{"type":"custom","customType":"ciel-aprovacao","data":{"ids":["secret-id"],"refused":false}}`,
		`{"type":"custom","customType":"secret-custom","data":"secret-data"}`,
		`{"type":"usage","model":"secret-model","provider":"secret-provider","usage":{"input":6,"cacheWrite":2,"cacheWrite1h":1},"note":"secret-note"}`,
		`{"type":"message","message":{"role":"assistant","stopReason":"error"}}`,
		`{"type":"message","message":{"role":"user","content":"secret-second"}}`,
		`{"type":"message","message":{"role":"assistant","stopReason":"secret-status"}}`,
		`{"type":"message","message":{"role":"toolResult","toolName":"ask_question","content":"secret-answer"}}`,
		`{"type":"message","message":{"role":"toolResult","toolName":"tasklist","details":{"tasks":[{"content":"secret-task"}]}}}`,
		`{"type":"message","message":{"role":"toolResult","toolName":"codemode","toolCallId":"secret-parent","nestedCalls":{"calls":[{"name":"ciel_map","id":"secret-map","status":"ok"}]}}}`,
	}
	var state State
	var events []Event
	for n, line := range lines {
		var entry Input
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatal(err)
		}
		next, added := state.Project("secret-session", n+1, &entry)
		events = append(events, added...)
		state = next
	}
	report := Summarize("secret-session", true, events)
	raw, err := json.Marshal(report)
	if err != nil || bytes.Contains(raw, []byte("secret")) {
		t.Fatalf("vazamento de dados ou erro: %v", err)
	}
	if report.ModelMs != 5.5 || report.Requests != 4 || report.Retries != 1 || report.Errors != 2 ||
		report.Decisions["approved"] != 1 || report.Decisions["reopened"] != 1 || report.Tools != 5 ||
		report.Usage.Input != 9 || report.Usage.CacheWrite != 2 || report.Usage.Cost.Total != .5 || !report.Partial {
		t.Fatalf("totais: %s", raw)
	}
	if len(events) != 12 || events[0].Model == "" || events[0].Model != events[1].Model ||
		events[2].Call == "" || events[2].Call != events[3].Call || events[7].Turn != 10 ||
		events[8].Tool != "ask_question" || events[9].Tool != "tasklist" || events[11].Tool != "ciel_map" ||
		events[11].ParentCall == "" || events[11].ParentCall != events[10].Call {
		t.Fatalf("correlação: %s", raw)
	}
}

func TestApprovalLifecycleMetrics(t *testing.T) {
	var state State
	var events []Event
	statuses := []string{"approval-requested", "approval-terminal-mounted", "approval-rpc-emitted", "approval-timeout"}
	for i, status := range statuses {
		entry := Input{Type: "custom", CustomType: "ciel-decisao", Data: json.RawMessage(
			`{"tool":"bash","toolCallId":"secret-call","status":"` + status + `","command":"secret-command","title":"secret-title"}`,
		)}
		next, added := state.Project("session", i+1, &entry)
		state = next
		if len(added) != 1 || added[0].Kind != "decision" || added[0].Status != status || added[0].Call == "" {
			t.Fatalf("%s: %+v", status, added)
		}
		events = append(events, added...)
	}
	report := Summarize("session", true, events)
	for _, status := range statuses {
		if report.Decisions[status] != 1 {
			t.Fatalf("decision %s missing from report: %+v", status, report.Decisions)
		}
	}
	raw, err := json.Marshal(events)
	if err != nil || bytes.Contains(raw, []byte("secret")) {
		t.Fatalf("vazamento de dados ou erro: %v", err)
	}
}

func TestSpecialistUsage(t *testing.T) {
	var entry Input
	entry.Type = "message"
	entry.Message.Role, entry.Message.ToolName = "toolResult", "subagent"
	entry.Message.Details = json.RawMessage(`{"tasks":[{"agent":"worker","status":"ok","tokens":19}]}`)
	_, events := (State{}).Project("id", 1, &entry)
	if len(events) != 2 || events[0].Tool != "subagent" || events[1].Tokens != 19 || events[1].Kind != "subagent" {
		t.Fatal(events)
	}
}

func TestReloadRuntimeIsKnown(t *testing.T) {
	var entry Input
	entry.Type = "message"
	entry.Message.Role, entry.Message.ToolName = "toolResult", "reload_runtime"
	_, events := (State{}).Project("id", 1, &entry)
	if len(events) != 1 || events[0].Tool != "reload_runtime" {
		t.Fatal(events)
	}
}

func TestDelegatedUsage(t *testing.T) {
	var entry Input
	err := json.Unmarshal([]byte(`{"type":"message","message":{"role":"toolResult","toolName":"ciel_delegate","toolCallId":"parent","usage":{"output":42},"details":{"tasks":[{"status":"ok","durationMs":12,"tokens":42},{"status":"timeout"},{"status":"secret"}]}}}`), &entry)
	if err != nil {
		t.Fatal(err)
	}
	_, events := (State{}).Project("id", 1, &entry)
	report := Summarize("id", false, events)
	if report.Tools != 1 || report.Usage.Output != 42 || len(events) != 4 || events[0].Tool != "ciel_delegate" ||
		events[1].Kind != "subagent" || events[1].ParentCall != events[0].Call || events[1].DurationMs != 12 ||
		events[1].Tokens != 42 || events[2].Task != 2 || events[2].Status != "timeout" || events[3].Status != "other" {
		t.Fatal(report)
	}
}
