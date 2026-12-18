package digest

import (
	"testing"

	"github.com/altvoratech/ciel/internal/history"
	"github.com/altvoratech/ciel/internal/metrics"
)

func TestInvestigationTimeline(t *testing.T) {
	c := collector{targets: make(map[string]textTarget)}
	c.Tools = make(map[string]*toolCount)
	add := func(at, body string, events ...metrics.Event) {
		t.Helper()
		if err := c.message("session", history.Entry{Timestamp: "2026-12-18T00:00:" + at + "Z"}, []byte(body), events); err != nil {
			t.Fatal(err)
		}
	}
	add("00", `{"message":{"role":"user","content":"inspect"}}`)
	add("03", `{}`, metrics.Event{Kind: "model", DurationMs: 3000, Status: "toolUse"})
	add("10", `{}`, metrics.Event{Kind: "tool", Tool: "codemode", DurationMs: 7000}, metrics.Event{Kind: "tool", Tool: "read", ParentCall: "batch", DurationMs: 6500})
	add("10", `{"message":{"role":"system","sections":{"ciel-guardian":"hint"}}}`)
	add("12", `{}`, metrics.Event{Kind: "model", DurationMs: 2000, Status: "stop"})
	add("12", `{"message":{"role":"system","sections":{"ciel-guardian":null}}}`)
	if c.turn.ElapsedMs != 12000 || c.turn.ModelMs != 5000 || len(c.turn.Timeline) != 2 ||
		c.turn.Timeline[0] != (modelStep{ModelMs: 3000, Direct: 1, Nested: 1, Advised: true}) ||
		c.turn.Timeline[1] != (modelStep{ModelMs: 2000}) {
		t.Fatalf("unexpected timeline: %+v", c.turn)
	}
}
