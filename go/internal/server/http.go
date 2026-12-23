// Package server fornece a interface HTTP local do Ciel.
package server

import (
	"io"
	"net/http"
)

// Handler permite testar o contrato HTTP sem abrir uma sessão de agente.
func Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, "{\"status\":\"ok\"}\n")
	})
	return mux
}
