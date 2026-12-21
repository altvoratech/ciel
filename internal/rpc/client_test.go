package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// O próprio binário de teste faz o papel do runtime. Cada cliente ganha pipes,
// processo e arquivos próprios. Nenhum teste depende de credenciais ou do Node.
func fixture(t *testing.T, mode, data string) (*Client, context.Context) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "fixture"), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestRPCProcess$")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "CIEL_TEST_RPC="+mode, "GORACE=atexit_sleep_ms=0")
	client, err := start(cmd, 250*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(func() {
		cancel()
		client.Close()
	})
	return client, ctx
}

func TestRPCProcess(t *testing.T) {
	mode := os.Getenv("CIEL_TEST_RPC")
	if mode == "" {
		return
	}
	data, err := os.ReadFile("fixture")
	if err != nil {
		os.Exit(2)
	}
	lines := bufio.NewScanner(os.Stdin)
	var held string
	for lines.Scan() {
		var cmd command
		if err := json.Unmarshal(lines.Bytes(), &cmd); err != nil {
			os.Exit(3)
		}
		if mode == "state" {
			os.Stdout.Write(data)
			os.Exit(0)
		}
		switch cmd.Type {
		case "request_ciel_mode":
			fmt.Printf(`{"id":%q,"type":"response","command":"request_ciel_mode","success":true,"data":{"cielMode":"build","pendingCielMode":%q}}`+"\n", cmd.ID, cmd.Mode)
		case "get_state":
			if mode == "reverse" {
				held = cmd.ID
				fmt.Println(`{"type":"agent_start"}`)
				continue
			}
			fmt.Printf(`{"id":%q,"type":"response","command":"get_state","success":true,"data":{"sessionId":%q}}`+"\n", cmd.ID, data)
		case "abort":
			fmt.Println(`{"type":"agent_settled","aborted":true}`)
			fmt.Printf(`{"type":"response","id":%q,"command":"abort","success":true}`+"\n", cmd.ID)
			if held != "" {
				fmt.Printf(`{"id":%q,"type":"response","command":"get_state","success":true,"data":{"sessionId":"late"}}`+"\n", held)
			}
		case "prompt":
			switch cmd.Message {
			case "handled", "/ciel modo status", "bad-status":
				if cmd.Message == "/ciel modo status" {
					fmt.Println(`{"type":"ciel_status","text":"Modo Ciel: Análise"}`)
				} else if cmd.Message == "bad-status" {
					fmt.Println(`{"type":"ciel_status"}`)
				}
				fmt.Printf(`{"type":"response","id":%q,"command":"prompt","success":true,"data":{"disposition":"handled"}}`+"\n", cmd.ID)
				continue
			case "reject":
				fmt.Printf(`{"type":"response","id":%q,"command":"prompt","success":false,"error":"rejected"}`+"\n", cmd.ID)
				continue
			case "early":
				fmt.Println(`{"type":"agent_settled","aborted":false}`)
			}
			fmt.Printf(`{"type":"response","id":%q,"command":"prompt","success":true,"data":{"disposition":"started"}}`+"\n", cmd.ID)
			fmt.Println(`{"type":"agent_start"}`)
			switch cmd.Message {
			case "early", "hold":
				continue
			case "stuck":
				time.Sleep(time.Minute)
			case "exit":
				os.Exit(7)
			case "partial":
				fmt.Print(`{"type":"agent_settled"`)
				os.Exit(0)
			case "invalid":
				fmt.Println(`{"type":"agent_settled"}`)
				continue
			case "retry", "failure":
				fmt.Println(`{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"overloaded","content":[]}}`)
				fmt.Println(`{"type":"agent_end","willRetry":true}`)
				if cmd.Message == "failure" {
					fmt.Println(`{"type":"auto_retry_end","success":false,"finalError":"unavailable"}`)
					fmt.Println(`{"type":"agent_settled","aborted":false}`)
					continue
				}
				fmt.Println(`{"type":"compaction_end","willRetry":true}`)
				fmt.Println(`{"type":"agent_start"}`)
			}
			fmt.Printf(`{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"thinking","thinking":"hidden"},{"type":"text","text":%q}]}}`+"\n", data)
			fmt.Println(`{"type":"agent_end","willRetry":false}`)
			fmt.Println(`{"type":"ciel_status","text":"Modo Ciel: Análise"}`)
			fmt.Println(`{"type":"agent_settled","aborted":false}`)
		}
	}
	os.Exit(0)
}

func TestLocalStatus(t *testing.T) {
	client, ctx := fixture(t, "session", "resposta")
	var events bytes.Buffer
	text, err := client.Prompt(ctx, "/ciel modo status", &events)
	if err != nil || text != "Modo Ciel: Análise" || strings.Count(events.String(), "\n") != 1 ||
		!strings.Contains(events.String(), `"type":"ciel_status"`) {
		t.Fatalf("status %q, erro %v, eventos %s", text, err, events.String())
	}
	if text, err := client.Prompt(ctx, "normal", nil); err != nil || text != "resposta" {
		t.Fatalf("turno após comando local: %q %v", text, err)
	}
	if _, err := client.Prompt(ctx, "bad-status", nil); err == nil || !strings.Contains(err.Error(), "ciel_status") {
		t.Fatalf("status incompleto: %v", err)
	}
	if _, err := client.State(ctx); err == nil {
		t.Fatal("conexão reutilizada após evento inválido")
	}
}

func TestPersistentSession(t *testing.T) {
	client, ctx := fixture(t, "session", "recovered")
	if _, err := client.Prompt(ctx, "reject", nil); err == nil || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("rejeição: %v", err)
	}
	for _, message := range []string{"handled", "early"} {
		if text, err := client.Prompt(ctx, message, nil); err != nil || text != "" {
			t.Fatalf("%s: %q %v", message, text, err)
		}
	}
	var events bytes.Buffer
	text, err := client.Prompt(ctx, "retry", &events)
	if err != nil || text != "recovered" || !strings.Contains(events.String(), "compaction_end") ||
		strings.Contains(events.String(), `"response"`) || !strings.HasSuffix(events.String(), "{\"type\":\"agent_settled\",\"aborted\":false}\n") {
		t.Fatalf("resposta %q, erro %v, eventos %s", text, err, events.String())
	}
	if _, err := client.Prompt(ctx, "failure", nil); err == nil || !strings.Contains(err.Error(), "unavailable") {
		t.Fatalf("erro final perdido: %v", err)
	}
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := client.State(ctx); err == nil {
		t.Fatal("consulta após encerramento")
	}
}

type notify chan struct{}

func (n notify) Write(p []byte) (int, error) {
	select {
	case n <- struct{}{}:
	default:
	}
	return len(p), nil
}

func beginTurn(t *testing.T, client *Client, ctx context.Context, message string) <-chan error {
	t.Helper()
	started := make(notify, 1)
	result := make(chan error, 1)
	go func() {
		_, err := client.Prompt(ctx, message, started)
		result <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	return result
}

func TestCancelAndReuse(t *testing.T) {
	client, ctx := fixture(t, "session", "same")
	turn, cancel := context.WithCancel(ctx)
	defer cancel()
	result := beginTurn(t, client, turn, "hold")
	if _, err := client.Prompt(ctx, "other", nil); !errors.Is(err, ErrBusy) {
		t.Fatalf("segundo prompt: %v", err)
	}
	mode, err := client.RequestCielMode(ctx, "ask")
	if err != nil || mode.CielMode != "build" || mode.PendingCielMode != "ask" {
		t.Fatalf("pedido de modo: %+v %v", mode, err)
	}
	state, err := client.State(ctx)
	if err != nil || state.ID != "same" {
		t.Fatalf("estado durante o turno: %+v %v", state, err)
	}
	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if text, err := client.Prompt(ctx, "again", nil); err != nil || text != "same" {
		t.Fatalf("retomada: %q %v", text, err)
	}
}

func TestOutOfOrderResponses(t *testing.T) {
	client, ctx := fixture(t, "reverse", "")
	// O primeiro pedido fica pendente no filho até que abort o libere.
	req, release, err := client.send(ctx, command{Type: "get_state"})
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := client.Abort(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case reply := <-req.records:
		if reply.Command != "get_state" || !strings.Contains(string(reply.Data), "late") {
			t.Fatalf("resposta trocada: %+v", reply)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}

func TestIndependentSessions(t *testing.T) {
	first, a := fixture(t, "session", "first")
	second, b := fixture(t, "session", "second")
	result := beginTurn(t, first, a, "hold")
	var events bytes.Buffer
	if text, err := second.Prompt(b, "normal", &events); err != nil || text != "second" || strings.Contains(events.String(), "first") {
		t.Fatalf("sessões misturadas: %q %v %s", text, err, events.String())
	}
	if err := first.Abort(a); err != nil {
		t.Fatal(err)
	}
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelamento da primeira sessão: %v", err)
	}
}

func TestLostProcess(t *testing.T) {
	for _, mode := range []string{"exit", "partial", "invalid"} {
		t.Run(mode, func(t *testing.T) {
			client, ctx := fixture(t, "session", "")
			if _, err := client.Prompt(ctx, mode, nil); err == nil || ctx.Err() != nil {
				t.Fatalf("turno incompleto: %v", err)
			}
		})
	}
}

func TestUnconfirmedAbortStopsSession(t *testing.T) {
	client, ctx := fixture(t, "session", "")
	turn, cancel := context.WithCancel(ctx)
	defer cancel()
	result := beginTurn(t, client, turn, "stuck")
	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelamento: %v", err)
	}
	if _, err := client.State(ctx); err == nil || ctx.Err() != nil {
		t.Fatalf("sessão incerta reutilizada: %v", err)
	}
}

func TestCloseStuckProcess(t *testing.T) {
	client, ctx := fixture(t, "session", "")
	result := beginTurn(t, client, ctx, "stuck")
	exited := make(chan error, 1)
	go func() { exited <- client.Close() }()
	select {
	case err := <-exited:
		if err == nil || <-result == nil {
			t.Fatal("processo travado não reportou falha")
		}
	case <-ctx.Done():
		t.Fatal("processo travado não foi encerrado")
	}
}
