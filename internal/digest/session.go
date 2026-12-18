package digest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/altvoratech/ciel/internal/history"
	"github.com/altvoratech/ciel/internal/metrics"
)

// The report, not the session, is the entire input to the offline viewer.
type report struct {
	Session     string                `json:"session"`
	Partial     bool                  `json:"partial"`
	Requests    int                   `json:"requests"`
	Steps       int                   `json:"steps"`
	ModelMs     float64               `json:"modelMs"`
	Errors      int                   `json:"errors"`
	Retries     int                   `json:"retries"`
	Compactions int                   `json:"compactions"`
	Signals     int                   `json:"signals"`
	Usage       metrics.Usage         `json:"usage"`
	Decisions   map[string]int        `json:"decisions"`
	Tools       map[string]*toolCount `json:"tools"`
	Activity    []*activity           `json:"activity"`
	toolCount
}

type toolCount struct {
	Calls    int `json:"calls"`
	Failures int `json:"failures"`
}

type modelStep struct {
	ModelMs float64 `json:"modelMs"`
	Direct  int     `json:"direct"`
	Nested  int     `json:"nested"`
	Advised bool    `json:"advised,omitempty"`
}

type activity struct {
	Timeline  []modelStep `json:"timeline,omitempty"`
	ModelMs   float64     `json:"modelMs"`
	ElapsedMs int64       `json:"elapsedMs"`
	start     time.Time
	Entry     int      `json:"entry"`
	EntryID   string   `json:"entryId,omitempty"`
	Prompt    string   `json:"prompt,omitempty"`
	Answer    string   `json:"answer,omitempty"`
	Outcome   string   `json:"outcome"`
	Steps     int      `json:"steps"`
	Signals   []string `json:"signals,omitempty"`
	toolCount
	answerEntry int
}

// Only the last edit of a message on this path can contribute its text.
type textTarget struct {
	text *string
}

type collector struct {
	report
	turn     *activity
	answerID string
	targets  map[string]textTarget
	runs     streaks
	inputs   map[string]arguments
}

func summarize(ctx context.Context, index *history.Index, tree history.Tree) (report, error) {
	m := tree.Metrics()
	c := collector{targets: make(map[string]textTarget)}
	c.report = report{
		Session: m.Session, Partial: m.Partial,
		Steps: m.Requests, ModelMs: m.ModelMs, Errors: m.Errors, Retries: m.Retries,
		Usage: m.Usage, Decisions: m.Decisions, Tools: make(map[string]*toolCount), Activity: []*activity{},
	}
	events := m.Events
	err := index.Walk(ctx, tree, func(entry history.Entry, raw []byte) error {
		// A single tool result can also carry the events of nested calls.
		n := 0
		for n < len(events) && events[n].Entry == entry.Seq {
			n++
		}
		batch := events[:n]
		events = events[n:]
		switch entry.Kind {
		case "compaction":
			c.Compactions++
			c.runs = streaks{}
		case "context_edit":
			if target, ok := c.targets[entry.Target]; ok {
				var edit struct {
					Replacement struct{ Content json.RawMessage }
				}
				if json.Unmarshal(raw, &edit) != nil {
					return errors.New("edição de contexto inválida")
				}
				*target.text = filteredText(edit.Replacement.Content)
			}
		case "message":
			return c.message(tree.ID, entry, raw, batch)
		}
		return nil
	})
	return c.report, err
}

func (c *collector) message(session string, entry history.Entry, raw []byte, events []metrics.Event) error {
	// User messages don't generate metrics. Other unmetered roles (e.g. system,
	// bashExecution) must not open a turn or contribute any text.
	if len(events) == 0 {
		var envelope struct {
			Message struct {
				Role     string
				Sections map[string]json.RawMessage
			}
		}
		if json.Unmarshal(raw, &envelope) != nil {
			return errors.New("mensagem inválida")
		}
		if envelope.Message.Role == "system" && c.turn != nil && c.turn.Steps > 0 {
			var hint string
			if json.Unmarshal(envelope.Message.Sections["ciel-guardian"], &hint) == nil && hint != "" {
				c.turn.Timeline[c.turn.Steps-1].Advised = true
			}
		}
		if envelope.Message.Role != "user" {
			return nil
		}
		c.Requests++
		c.turn, c.runs, c.inputs, c.answerID = nil, streaks{}, nil, ""
	}
	if c.turn == nil {
		c.turn = &activity{Entry: entry.Seq, EntryID: entry.ID, Outcome: "Sem resposta final"}
		c.turn.start, _ = time.Parse(time.RFC3339Nano, entry.Timestamp)
		c.Activity = append(c.Activity, c.turn)
	}
	if len(events) == 0 {
		return c.collectText(entry.ID, raw, &c.turn.Prompt)
	}
	if end, err := time.Parse(time.RFC3339Nano, entry.Timestamp); err == nil && !c.turn.start.IsZero() && !end.Before(c.turn.start) {
		c.turn.ElapsedMs = end.Sub(c.turn.start).Milliseconds()
	}
	if events[0].Kind == "tool" {
		for _, e := range events {
			if e.Kind != "tool" {
				continue
			}
			if c.turn.Steps > 0 {
				step := &c.turn.Timeline[c.turn.Steps-1]
				if e.ParentCall == "" {
					step.Direct++
				} else {
					step.Nested++
				}
			}
			c.observe(c.turn, &c.runs, e, c.inputs[e.Call])
			delete(c.inputs, e.Call)
		}
		return nil
	}
	delete(c.targets, c.answerID)
	c.turn.Answer, c.turn.answerEntry, c.inputs = "", 0, nil
	c.turn.Steps++
	c.turn.ModelMs += events[0].DurationMs
	c.turn.Timeline = append(c.turn.Timeline, modelStep{ModelMs: events[0].DurationMs})
	c.turn.Outcome = outcome(events[0].Status)
	if events[0].Status == "stop" {
		c.answerID, c.turn.answerEntry = entry.ID, entry.Seq
		return c.collectText(entry.ID, raw, &c.turn.Answer)
	}
	if events[0].Status == "toolUse" {
		c.inputs = callInputs(session, raw)
	}
	return nil
}

func (c *collector) collectText(id string, raw []byte, dest *string) error {
	var envelope struct {
		Message struct{ Content json.RawMessage }
	}
	if json.Unmarshal(raw, &envelope) != nil {
		return errors.New("conteúdo inválido")
	}
	c.targets[id] = textTarget{dest}
	*dest = filteredText(envelope.Message.Content)
	return nil
}

func outcome(status string) string {
	switch status {
	case "stop":
		return "Concluído"
	case "error":
		return "Erro"
	case "aborted":
		return "Interrompido"
	case "length":
		return "Limite atingido"
	default:
		return "Sem resposta final"
	}
}

// Apply the same privacy filters to the text of a message or replacement.
func filteredText(content json.RawMessage) string {
	var text string
	if len(content) > 0 && content[0] == '[' {
		var parts []struct{ Type, Text string }
		if json.Unmarshal(content, &parts) != nil {
			return ""
		}
		var blocks []string
		for _, part := range parts {
			if part.Type == "text" {
				blocks = append(blocks, part.Text)
			}
		}
		text = strings.Join(blocks, "\n")
	} else if json.Unmarshal(content, &text) != nil {
		return ""
	}
	// CLI-supplied notes, attachments and expanded skills share the user text block.
	// Older persisted sessions used a Portuguese prefix. Never export their private notes.
	if strings.HasPrefix(text, "Project note (context): ") || strings.HasPrefix(text, "Nota do projeto (contexto): ") {
		_, text, _ = strings.Cut(text, "\n\n")
	}
	if strings.HasPrefix(text, `<file name="`) {
		end := strings.LastIndex(text, "</file>\n")
		if end == -1 {
			return ""
		}
		text = text[end+len("</file>\n"):]
	}
	if strings.HasPrefix(text, `<skill name="`) {
		_, text, _ = strings.Cut(text, "\n</skill>")
	}
	var fence string
	var lines []string
	for line := range strings.SplitSeq(strings.ReplaceAll(text, "\r", ""), "\n") {
		trimmed := strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(trimmed, fence) && strings.Trim(trimmed, fence[:1]) == "" {
				fence = ""
			}
			continue
		}
		if fence = codeFence.FindString(trimmed); fence != "" {
			line = "[bloco de código omitido]"
		}
		lines = append(lines, line)
	}
	var out strings.Builder
	writeFiltered(&out, lines, "")
	return strings.TrimSpace(out.String())
}

// Tool arguments are arbitrary JSON. Compare decoded values, never stringify them.
type arguments map[string]any

func callInputs(session string, raw []byte) map[string]arguments {
	var envelope struct {
		Message struct {
			Content []struct {
				Type, ID  string
				Arguments arguments
			}
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&envelope) != nil {
		return nil
	}
	inputs := make(map[string]arguments)
	for _, part := range envelope.Message.Content {
		if _, hidden := part.Arguments["redacted"]; part.Type == "toolCall" && !hidden && part.ID != "" {
			inputs[metrics.CallID(session, part.ID)] = part.Arguments
		}
	}
	return inputs
}

// Guardian, adapted from ciel-export: signal once per streak, never block execution.
type streaks struct {
	name                string
	input               arguments
	failures, identical int
}

func (r *report) observe(turn *activity, s *streaks, e metrics.Event, input arguments) {
	if r.Tools[e.Tool] == nil {
		r.Tools[e.Tool] = &toolCount{}
	}
	for _, count := range []*toolCount{&r.toolCount, &turn.toolCount, r.Tools[e.Tool]} {
		count.Calls++
		if e.Status == "error" {
			count.Failures++
		}
	}
	if s.name != e.Tool || e.Tool == "other" {
		*s = streaks{name: e.Tool}
	}
	signal := func(reason string) {
		turn.Signals = append(turn.Signals, fmt.Sprintf("%s · %s", e.Tool, reason))
		r.Signals++
	}
	if e.Status != "error" {
		s.failures = 0
	} else {
		s.failures++
		if s.failures == 3 {
			signal("3 ou mais falhas consecutivas")
		}
	}
	if input == nil || !reflect.DeepEqual(s.input, input) {
		s.input, s.identical = input, 0
	}
	if input != nil {
		s.identical++
		if s.identical == 3 {
			signal("3 ou mais chamadas consecutivas com os mesmos argumentos")
		}
	}
}
