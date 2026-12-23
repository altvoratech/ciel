package server

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/altvoratech/ciel/internal/config"
)

func TestWebOrigin(t *testing.T) {
	const host = "127.0.0.1:4179"
	handler, closeWeb := Web(t.Context(), host)
	defer closeWeb()
	for _, tc := range []struct {
		host, origin, site string
		status             int
	}{
		{host, "http://" + host, "same-origin", 200},
		{"example.org", "", "", 403},
		{host, "null", "", 403},
		{host, "http://127.0.0.1:4180", "same-site", 403},
		{host, "", "cross-site", 403},
	} {
		req := httptest.NewRequest("GET", "http://"+tc.host+"/healthz", nil)
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("Sec-Fetch-Site", tc.site)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != tc.status || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatalf("%+v: %d", tc, w.Code)
		}
	}
}

func TestWebChatIdentity(t *testing.T) {
	cwd := t.TempDir()
	project := config.Project{Profile: filepath.Join(t.TempDir(), "agent"), CWD: cwd}
	h := hub{ctx: t.Context(), project: project}
	if err := h.open(t.Context()); err != nil {
		t.Fatal(err)
	}
	defer h.close()
	post := func(path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.api(w, r)
		return w
	}
	for _, body := range []string{`null`, `{} {}`, `{"cwd":"."}`, `{"session":"../other"}`, `{"text":"` + strings.Repeat("x", 1<<20) + `"}`} {
		if w := post("/chats", body); w.Code != 400 {
			t.Fatal(w.Code)
		}
	}
	if w := post("/chats", "{}"); w.Code != 200 {
		t.Fatal(w.Body)
	}
	items, err := h.list(t.Context())
	if err != nil || len(items) != 1 {
		t.Fatal(items, err)
	}
	c, err := h.lookup(t.Context(), items[0].ID)
	if err != nil || c.id == c.sid || c.cwd != cwd {
		t.Fatal(c, err)
	}
	c.busy = true
	if w := post("/chat", `{"chatId":"`+c.id+`","text":"again"}`); w.Code != 409 {
		t.Fatal(w.Code)
	}
	if w := post("/abort", `{"chatId":"`+c.sid+`"}`); w.Code != 404 {
		t.Fatal(w.Code)
	}
}

func TestApprovalDeadlineAndRace(t *testing.T) {
	c := &chat{}
	id := uuid()
	c.pending = &approval{request: event{"id": id}, expires: time.Now().Add(-time.Second), answer: make(chan string, 1)}
	submit := func() int {
		w := httptest.NewRecorder()
		c.control(w, "/approve", input{ID: id, Decision: "allow"})
		return w.Code
	}
	if submit() != 404 || len(c.pending.answer) != 0 {
		t.Fatal("expired decision accepted")
	}
	c.pending.expires = time.Now().Add(time.Minute)
	var wins atomic.Int32
	var wg sync.WaitGroup
	for range 32 {
		wg.Go(func() {
			switch code := submit(); code {
			case 200:
				wins.Add(1)
			case 404:
			default:
				t.Errorf("decision: %d", code)
			}
		})
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Fatal(wins.Load())
	}
}

func TestObserverAndPolicyBoundary(t *testing.T) {
	slow := make(chan event)
	live := make(chan event, 10)
	c := &chat{id: uuid(), observers: map[chan event]bool{slow: true, live: true}}
	ctx, cancel := context.WithCancelCause(t.Context())
	defer cancel(nil)
	tr := turn{ctx: ctx, cancel: cancel, c: c, id: uuid(), tools: map[string]*call{}}
	// The select with approval-like labels must produce no event: only method "approval" asks for a decision.
	for _, line := range []string{
		`{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"private"}}`,
		`{"type":"tool_execution_start","toolCallId":"1","toolName":"write","args":{"path":"a.txt","apiKey":"k","content":"` + strings.Repeat("é", 1500) + `"}}`,
		`{"type":"extension_ui_request","method":"select","options":["Negar","Permitir"],"title":"\"write\"","id":"` + uuid() + `"}`,
		`{"type":"extension_ui_request","method":"approval","toolName":"write","title":"Revisar","id":"` + uuid() + `"}`,
		`{"type":"tool_execution_end","toolCallId":"1","toolName":"write","isError":true,"result":{"content":[{"type":"text","text":"blocked"}]}}`,
		`{"type":"auto_compaction_start","reason":"threshold"}`,
		`{"type":"auto_compaction_end","aborted":false}`,
		`{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"ok"}],"usage":{"input":2}}}`,
	} {
		if _, err := tr.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	if len(live) != 4 || len(c.events) != 6 || c.observers[slow] {
		t.Fatal(c.events)
	}
	if e := <-live; e["outcome"] != "no_ui" || e["approved"] != false || e["tool"] != "write" {
		t.Fatal(e)
	}
	// The panel keeps arguments, hides credentials and cuts long contents (UTF-8 safe).
	if e := <-live; e["type"] != "tool_start" {
		t.Fatal(e)
	} else if in := e["input"].(object); in["path"] != "a.txt" || in["apiKey"] != "[oculto]" ||
		!strings.HasSuffix(in["content"].(string), "… [3000 bytes no original]") || !utf8.ValidString(in["content"].(string)) {
		t.Fatal(in)
	}
	if e := <-live; e["type"] != "tool_end" || e["detail"] != "blocked" || e["isError"] != true {
		t.Fatal(e)
	}
	if e := <-live; e["type"] != "session_compact" || e["reason"] != "threshold" {
		t.Fatal(e)
	}
}
