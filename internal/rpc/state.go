package rpc

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/altvoratech/ciel/internal/session"
)

// RequestCielMode não ocupa o canal de eventos do turno ativo.
func (c *Client) RequestCielMode(ctx context.Context, mode string) (session.ModeState, error) {
	var state session.ModeState
	data, err := c.invoke(ctx, command{Type: "request_ciel_mode", Mode: mode})
	if err != nil {
		return state, err
	}
	if err = json.Unmarshal(data, &state); err != nil || state.CielMode == "" {
		return session.ModeState{}, errors.New("estado de modo inválido")
	}
	return state, nil
}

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
