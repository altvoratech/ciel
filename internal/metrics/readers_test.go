package metrics

import "testing"

func TestBuiltinReadersOnly(t *testing.T) {
	for _, name := range []string{"ciel_history", "ciel_metrics", "ciel_private_name"} {
		var in Input
		in.Type, in.Message.Role, in.Message.ToolName = "message", "toolResult", name
		_, events := (State{}).Project("test", 1, &in)
		want := name
		if name == "ciel_private_name" {
			want = "other"
		}
		if events[0].Tool != want {
			t.Errorf("%s: got %s", name, events[0].Tool)
		}
	}
}
