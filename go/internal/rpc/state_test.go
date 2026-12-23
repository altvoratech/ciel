package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestStateContract(t *testing.T) {
	input, err := os.ReadFile("../../../testdata/rpc/state.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	client, ctx := fixture(t, "state", string(input))
	state, err := client.State(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.ID != "local-1" || state.File != "example.jsonl" || state.MessageCount != 3 ||
		state.Model == nil || state.Model.Provider != "fixture" || state.Model.ID != "local" {
		t.Fatalf("estado incorreto: %+v", state)
	}
	output, err := json.Marshal(state)
	if err != nil || strings.Contains(string(output), "private") {
		t.Fatal("a saída deve omitir cabeçalhos do provedor", err)
	}
}

func TestJSONLFraming(t *testing.T) {
	event := `{"type":"message_update","delta":"` + strings.Repeat("a", 70000) + "\u2028\u2029" + "\"}\r\n"
	reply := `{"type":"response","id":"1","command":"get_state","success":true,"data":{"sessionId":"ok"}}`
	client, ctx := fixture(t, "state", event+reply+"\r\n")
	state, err := client.State(ctx)
	if err != nil || state.ID != "ok" {
		t.Fatalf("evento grande ou separador Unicode interrompeu a leitura: %v", err)
	}
}

func TestInvalidState(t *testing.T) {
	for name, input := range map[string]string{
		"unexpected EOF": `{"type":"agent_end"}`,
		"truncated":      `{"type":"response"`,
		"wrong id":       `{"type":"response","id":"other","command":"get_state","success":true,"data":{"sessionId":"x"}}`,
		"wrong command":  `{"type":"response","id":"1","command":"prompt","success":true,"data":{"sessionId":"x"}}`,
		"failure":        `{"type":"response","id":"1","command":"get_state","success":false,"error":"failed"}`,
		"missing id":     `{"type":"response","id":"1","command":"get_state","success":true,"data":{}}`,
	} {
		t.Run(name, func(t *testing.T) {
			client, ctx := fixture(t, "state", input)
			if _, err := client.State(ctx); err == nil || errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("resposta inválida aceita")
			}
		})
	}
}

func TestCancelledState(t *testing.T) {
	client, parent := fixture(t, "session", "cancel")
	ctx, cancel := context.WithCancel(parent)
	cancel()
	if _, err := client.State(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelamento perdido: %v", err)
	}
}
