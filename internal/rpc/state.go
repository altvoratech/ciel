package rpc

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/altvoratech/ciel/internal/session"
)

// State consulta a sessão ativa, inclusive durante uma execução.
func (c *Client) State(ctx context.Context) (session.State, error) {
	data, err := c.call(ctx, "get_state")
	if err != nil {
		return session.State{}, err
	}
	var state session.State
	if err := json.Unmarshal(data, &state); err != nil || state.ID == "" {
		return session.State{}, errors.New("estado de sessão inválido")
	}
	return state, nil
}
