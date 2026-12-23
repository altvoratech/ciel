package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

// Abort pede a interrupção do turno. Prompt aguarda também o agent_settled.
func (c *Client) Abort(ctx context.Context) error {
	_, err := c.call(ctx, "abort")
	return err
}

// Prompt conduz um turno e retorna o último texto do assistente. Quando events
// é fornecido, recebe os eventos JSONL em ordem, sem as respostas de controle.
func (c *Client) Prompt(ctx context.Context, message string, events io.Writer) (string, error) {
	if strings.TrimSpace(message) == "" {
		return "", errors.New("prompt vazio")
	}
	req, release, err := c.send(ctx, command{Type: "prompt", Message: message})
	if err != nil {
		return "", err
	}
	defer release()
	var turn outcome
	var abort <-chan record
	var interrupted error
	for !turn.complete() || abort != nil {
		select {
		case r := <-req.records:
			if r.Type == "response" {
				if err := r.check("prompt"); err != nil {
					if interrupted != nil {
						c.stop(interrupted)
						return "", interrupted
					}
					return "", err
				}
			} else if events != nil {
				if _, err := events.Write(append(r.raw, '\n')); err != nil {
					c.stop(err)
					return "", err
				}
			}
			if err := turn.accept(r); err != nil {
				c.stop(err)
				return "", err
			}
		case <-ctx.Done():
			if interrupted != nil {
				// Sem confirmação, um evento tardio poderia encerrar o turno seguinte.
				c.stop(interrupted)
				return "", interrupted
			}
			interrupted = ctx.Err()
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(context.Background(), c.grace)
			defer cancel()
			// O runtime pode emitir agent_settled antes de responder a abort.
			pending, finish, err := c.send(ctx, command{Type: "abort"})
			if err != nil {
				c.stop(err)
				return "", interrupted
			}
			defer finish()
			abort = pending.records
		case reply := <-abort:
			if err := reply.check("abort"); err != nil {
				c.stop(err)
				return "", interrupted
			}
			abort = nil
		case <-c.stopped:
			if interrupted != nil {
				return "", interrupted
			}
			return "", c.err
		}
	}
	if interrupted != nil {
		return "", interrupted
	}
	if turn.disposition == "handled" && turn.status != "" {
		return turn.status, turn.err
	}
	return turn.text, turn.err
}

type outcome struct {
	status      string
	disposition string
	settled     bool
	text        string
	err         error
}

func (t *outcome) complete() bool {
	return t.disposition == "handled" || t.disposition != "" && t.settled
}

func (t *outcome) accept(r record) error {
	switch r.Type {
	case "ciel_status":
		var event struct{ Text string }
		if err := json.Unmarshal(r.raw, &event); err != nil || event.Text == "" {
			return errors.New("ciel_status sem texto válido")
		}
		t.status = event.Text
	case "response":
		var ack struct{ Disposition string }
		if err := json.Unmarshal(r.Data, &ack); err != nil {
			return fmt.Errorf("aceite de prompt inválido: %w", err)
		}
		switch ack.Disposition {
		case "handled", "queued", "started":
			t.disposition = ack.Disposition
		default:
			return fmt.Errorf("disposição de prompt inválida: %q", ack.Disposition)
		}
	case "message_end":
		var event struct {
			Message struct {
				Role, StopReason, ErrorMessage, CustomType string
				Content                                    json.RawMessage
			}
		}
		if err := json.Unmarshal(r.raw, &event); err != nil {
			return err
		}
		msg := event.Message
		if msg.Role == "custom" && msg.CustomType == "ciel-mudancas" {
			return json.Unmarshal(msg.Content, &t.text)
		}
		if msg.Role != "assistant" {
			return nil
		}
		// Uma tentativa posterior pode substituir uma falha intermediária.
		t.text, t.err = "", nil
		switch msg.StopReason {
		case "aborted":
			t.err = context.Canceled
			return nil
		case "error":
			t.err = fmt.Errorf("erro do modelo: %s", msg.ErrorMessage)
			return nil
		case "length":
			t.err = errors.New("resposta truncada pelo limite de saída do modelo")
		}
		var blocks []struct{ Type, Text string }
		if err := json.Unmarshal(msg.Content, &blocks); err != nil {
			return fmt.Errorf("conteúdo do assistente inválido: %w", err)
		}
		var texts []string
		for _, block := range blocks {
			if block.Type == "text" {
				texts = append(texts, block.Text)
			}
		}
		t.text = strings.Join(texts, "\n")
	case "auto_retry_end":
		if !r.Success {
			var event struct{ FinalError string }
			if err := json.Unmarshal(r.raw, &event); err != nil {
				return err
			}
			t.err = fmt.Errorf("tentativas esgotadas: %s", event.FinalError)
		}
	case "agent_settled":
		var event struct{ Aborted *bool }
		if err := json.Unmarshal(r.raw, &event); err != nil || event.Aborted == nil {
			return errors.New("agent_settled sem estado de cancelamento válido")
		}
		t.settled = true
		if *event.Aborted {
			t.err = context.Canceled
		}
	}
	return nil
}
