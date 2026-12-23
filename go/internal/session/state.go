// Package session define a visão da sessão usada pelos clientes Go.
package session

// ModeState distingue o modo em vigor da intenção local.
type ModeState struct {
	CielMode        string `json:"cielMode,omitempty"`
	PendingCielMode string `json:"pendingCielMode,omitempty"`
}

// State expõe apenas os campos públicos necessários para a consulta local.
// O objeto de modelo completo pode conter cabeçalhos de autenticação.
type State struct {
	ModeState
	ID           string `json:"sessionId"`
	File         string `json:"sessionFile,omitempty"`
	MessageCount int    `json:"messageCount"`
	Model        *struct {
		Provider string `json:"provider"`
		ID       string `json:"id"`
	} `json:"model,omitempty"`
}
