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
		report.Decisions["approved"] != 1 || report.Decisions["reopened"] != 1 || report.Tools != 1 ||
		report.Usage.Input != 9 || report.Usage.CacheWrite != 2 || report.Usage.Cost.Total != .5 || !report.Partial {
		t.Fatalf("totais: %s", raw)
	}
	if len(events) != 8 || events[0].Model == "" || events[0].Model != events[1].Model ||
		events[2].Call == "" || events[2].Call != events[3].Call || events[7].Turn != 10 {
		t.Fatalf("correlação: %s", raw)
	}
}
