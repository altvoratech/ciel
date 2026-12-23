package main

import (
	"strings"
	"testing"
)

func TestRejectUnexpectedArgumentsBeforeStartingRuntime(t *testing.T) {
	t.Setenv("CIEL_PACKAGE_DIR", t.TempDir())
	for _, args := range [][]string{
		{"state", "--mode", "text"},
		{"state", "--continue", "prompt"},
		{"prompt"},
		{"prompt", "--continue", "--no-session", "hello"},
		{"prompt", "--timeout", "0", "hello"},
		{"prompt", "--model", "--mode", "hello"},
		{"prompt", "hello", "  "},
		{"--version", "prompt"},
		{"unknown"},
	} {
		if err := run(args); err == nil || !strings.Contains(err.Error(), "Uso:") {
			t.Fatalf("argumentos %q: esperado erro de uso, recebido %v", args, err)
		}
	}
}
