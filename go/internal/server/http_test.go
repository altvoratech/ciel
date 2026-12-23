package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHTTPContract(t *testing.T) {
	handler := Handler()
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"GET", "/healthz", http.StatusOK},
		{"POST", "/healthz", http.StatusMethodNotAllowed},
		{"GET", "/unknown", http.StatusNotFound},
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(tc.method, tc.path, nil))
		if response.Code != tc.status {
			t.Errorf("%s %s: HTTP %d, esperado %d", tc.method, tc.path, response.Code, tc.status)
		}
		if tc.status == http.StatusOK && (response.Header().Get("Content-Type") != "application/json" ||
			response.Body.String() != "{\"status\":\"ok\"}\n") {
			t.Errorf("resposta de saúde inválida: %s", response.Body)
		}
	}
}
