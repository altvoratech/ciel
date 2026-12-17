package digest

import (
	"encoding/json"
	"testing"
)

func TestPrivateProjectNote(t *testing.T) {
	for _, prefix := range []string{"Project note (context): ", "Nota do projeto (contexto): "} {
		raw, err := json.Marshal(prefix + `{"key":"private"}` + "\n\nPedido")
		if err != nil || filteredText(raw) != "Pedido" {
			t.Fatal("expected the request without the private note")
		}
	}
}
