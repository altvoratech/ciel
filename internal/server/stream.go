package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

type event map[string]any
type approval struct {
	request event
	answer  chan string
	expires time.Time
}

var errAbort = errors.New("turno interrompido")
var errShutdown = errors.New("servidor encerrando")

func (c *chat) control(w http.ResponseWriter, path string, in input) {
	c.mu.Lock()
	defer c.mu.Unlock()
	p := c.pending
	if p != nil && !time.Now().Before(p.expires) {
		p = nil
	}
	switch path {
	case "/pending":
		items := []event{}
		if p != nil {
			items = append(items, p.request)
		}
		respond(w, 200, object{"pending": items})
	case "/abort":
		if c.cancel != nil {
			c.cancel(errAbort)
			c.pending = nil
		}
		respond(w, 200, object{"ok": c.cancel != nil})
	case "/approve":
		if in.Decision != "allow" && in.Decision != "deny" {
			problem(w, 400, "decisão inválida")
			return
		}
		if p == nil || p.request["id"] != in.ID {
			problem(w, 404, "aprovação expirada")
			return
		}
		c.pending = nil
		p.answer <- in.Decision
		respond(w, 200, object{"ok": true, "approved": in.Decision == "allow"})
	}
}

func frame(w http.ResponseWriter, name string, data any) error {
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
	defer rc.SetWriteDeadline(time.Time{})
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if name != "" {
		name = "event: " + name + "\n"
	}
	if _, err = fmt.Fprintf(w, "%sdata: %s\n\n", name, raw); err != nil {
		return err
	}
	return rc.Flush()
}

// Snapshot and registration share a lock. A slow observer reconnects to a
// fresh snapshot instead of holding up approvals or the model's output.
func (c *chat) observe(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 200
	}
	live := r.URL.Query().Get("live") == "1"
	c.mu.Lock()
	snapshot := append([]event{}, c.events[max(0, len(c.events)-min(limit, 1000)):]...)
	var ch chan event
	if live {
		ch = make(chan event, 64)
		c.observers[ch] = true
	}
	c.mu.Unlock()
	if !live {
		respond(w, 200, object{"events": snapshot})
		return
	}
	defer func() { c.mu.Lock(); delete(c.observers, ch); c.mu.Unlock() }()
	w.Header().Set("Content-Type", "text/event-stream")
	if frame(w, "", object{"snapshot": snapshot}) != nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-r.Context().Done():
			return
		case e, ok := <-ch:
			if !ok || frame(w, "", e) != nil {
				return
			}
		}
	}
}

type turn struct {
	c          *chat
	ctx        context.Context
	cancel     context.CancelCauseFunc
	w          http.ResponseWriter
	id         string
	tools      map[string]*call
	dialog     *approval
	compaction string
}

func (t *turn) emit(kind string, e event) {
	c := t.c
	c.mu.Lock()
	c.seq++
	e["ts"] = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	e["chat"], e["turnId"], e["seq"], e["type"] = c.id, t.id, c.seq, kind
	if kind == "approval_request" {
		c.pending = t.dialog
	}
	if kind != "text_delta" && kind != "thinking_delta" {
		stored := e
		if kind == "approval_request" || kind == "tool_start" {
			stored = event{}
			for k, v := range e {
				stored[k] = v
			}
			stored["input"] = persisted("", e["input"])
		}
		logEvent(stored)
		if len(c.events) >= 1000 {
			c.events[0] = nil
			c.events = c.events[1:]
		}
		c.events = append(c.events, stored)
		if kind != "assistant_text" && kind != "usage" {
			for ch := range c.observers {
				select {
				case ch <- stored:
				default:
					delete(c.observers, ch)
					close(ch)
				}
			}
		}
	}
	c.mu.Unlock()
	if t.w != nil && frame(t.w, kind, e) != nil {
		t.w = nil
		t.cancel(context.Canceled)
	}
}

func (t *turn) review(id, title string, timeout int) {
	c := t.c
	start := time.Now()
	if timeout <= 0 || timeout > 120000 {
		timeout = 120000
	}
	deadline := start.Add(time.Duration(timeout) * time.Millisecond)
	tool := dialogTool(title)
	if t.w == nil || t.ctx.Err() != nil {
		t.emit("approval_decision", event{"id": id, "tool": tool, "approved": false, "outcome": "no_ui", "by": "none", "waitedMs": 0})
		t.cancel(context.Canceled)
		return
	}
	request := event{"id": id, "chatId": c.id, "tool": tool, "input": object{"revisão": title}}
	p := &approval{request: request, answer: make(chan string, 1), expires: deadline}
	// Publish the complete envelope before allowing other tabs to read it.
	t.dialog = p
	t.emit("approval_request", request)
	choice, by, value := "cancel", "none", ""
	select {
	case choice = <-p.answer:
		by = "user"
		if choice == "allow" {
			value = "Permitir"
		} else {
			value = "Negar"
		}
	case <-time.After(time.Until(deadline)):
	case <-t.ctx.Done():
	}
	c.mu.Lock()
	c.pending = nil
	c.mu.Unlock()
	if t.ctx.Err() != nil {
		choice, value, by = "cancel", "", "disconnect"
		switch context.Cause(t.ctx) {
		case errAbort:
			by = "abort"
		case errShutdown:
			by = "shutdown"
		}
	}
	t.emit("approval_decision", event{"id": id, "tool": tool, "approved": choice == "allow", "outcome": choice, "by": by, "waitedMs": time.Since(start).Milliseconds()})
	if t.ctx.Err() == nil {
		ctx, cancel := context.WithTimeout(t.ctx, 2*time.Second)
		defer cancel()
		if err := c.client.Answer(ctx, id, value); err != nil {
			t.cancel(errAbort)
		}
	}
}

// Enter and leave with op held; the RPC event sink is owned by this goroutine.
func (h *hub) run(c *chat, w http.ResponseWriter, r *http.Request, text, model string) {
	ctx, cancel := context.WithCancelCause(r.Context())
	defer cancel(nil)
	stop := context.AfterFunc(h.ctx, func() { cancel(errShutdown) })
	defer stop()
	c.busy = true
	c.turn++
	t := turn{c: c, ctx: ctx, cancel: cancel, w: w, id: fmt.Sprintf("%s-t%d", uuid(), c.turn), tools: make(map[string]*call)}
	c.mu.Lock()
	c.cancel = cancel
	c.mu.Unlock()
	ready := object{"chatId": c.id, "sessionId": c.sid, "resumed": c.resumed, "lost": c.lost}
	c.resumed = false
	c.op.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	start := time.Now()
	if frame(w, "ready", ready) != nil {
		cancel(context.Canceled)
	}
	t.emit("turn_start", event{"prompt": text, "model": model})
	_, err := c.client.Prompt(ctx, text, &t)
	c.mu.Lock()
	c.cancel = nil
	c.mu.Unlock()
	for id, tool := range t.tools {
		t.endTool(id, tool, true, "Execução interrompida")
	}
	c.op.Lock()
	c.busy = false
	if saveErr := h.save(c, text); err == nil {
		err = saveErr
	}
	outcome := "ok"
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		outcome = "aborted"
	} else if err != nil {
		outcome = "error"
		t.emit("turn_error", event{"error": short(err.Error(), 512)})
	}
	t.emit("turn_end", event{"outcome": outcome, "ms": time.Since(start).Milliseconds()})
}
