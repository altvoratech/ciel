package rpc

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"time"
)

// StartWeb uses a fixed identity, not --continue (which could select another tab).
func StartWeb(entry, cwd, profile, dir, id string) (*Client, error) {
	cmd := exec.Command("node", entry, "--no-extensions", "--session-id", id, "--session-dir", dir)
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "CIEL_CODING_AGENT_DIR="+profile, "CIEL_RPC_HEADLESS=0", "CIEL_RPC_WEB=1")
	cmd.Stderr = os.Stderr
	isolateSignals(cmd)
	return start(cmd, 2*time.Second)
}

type Model struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name"`
}

type WebState struct {
	Mode        string  `json:"mode"`
	PendingMode string  `json:"pendingMode,omitempty"`
	Models      []Model `json:"models"`
	Tools       []struct {
		Name               string `json:"name"`
		Description        string `json:"description"`
		Active             bool   `json:"active"`
		MayRequireApproval bool   `json:"mayRequireApproval"`
	} `json:"tools"`
}

func (c *Client) WebState(ctx context.Context) (WebState, error) {
	var state WebState
	raw, err := c.call(ctx, "get_web_state")
	if err == nil {
		err = json.Unmarshal(raw, &state)
	}
	return state, err
}

func (c *Client) SetModel(ctx context.Context, provider, id string) error {
	_, err := c.invoke(ctx, command{Type: "set_model", Provider: provider, ModelID: id})
	return err
}

func (c *Client) Messages(ctx context.Context) (json.RawMessage, error) {
	return c.call(ctx, "get_messages")
}

// Decide answers an approval request with "approve", "refuse" or "" (cancel). Dialog responses have
// no RPC acknowledgement; the runtime owns the decision.
func (c *Client) Decide(ctx context.Context, id, decision string) error {
	select {
	case c.writes <- command{Type: "extension_ui_response", ID: id, Decision: decision, Cancelled: decision == ""}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-c.stopped:
		return c.err
	}
}
