package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalCommandsAndNoteScope(t *testing.T) {
	home := t.TempDir()
	t.Chdir(home)
	t.Setenv("CIEL_PACKAGE_DIR", home)
	t.Setenv("CIEL_CODING_AGENT_DIR", filepath.Join(home, "profile"))
	t.Setenv("CIEL_CODING_AGENT_SESSION_DIR", filepath.Join(home, "empty"))
	ctx := t.Context()
	var out bytes.Buffer
	command := func(input string, args ...string) string {
		t.Helper()
		out.Reset()
		if err := local(ctx, args, strings.NewReader(input), &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	for _, args := range [][]string{
		{"memory", "set", "build", "unexpected"}, {"memory"}, {"memory", "erase"},
		{"history", "a", "b"}, {"metrics", "--rebuild"}, {"history", "--branch"},
	} {
		if err := run(args); err == nil || !strings.Contains(err.Error(), "Uso:") {
			t.Fatalf("argumentos %q: %v", args, err)
		}
	}
	if got := command("", "history"); got != "[]\n" {
		t.Fatal(got)
	}
	command("nota privada", "memory", "set", "build")
	if got := command("", "memory", "list"); got != "[\"build\"]\n" {
		t.Fatal(got)
	}
	cwd, err := filepath.EvalSymlinks(home)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "chat.jsonl")
	for _, dir := range []string{cwd + "-other", cwd} {
		raw := fmt.Sprintf(`{"type":"session","id":"S","cwd":%q,"timestamp":"2026-12-16T10:00:00Z","version":3}`, dir)
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		prompt, err := withNote(ctx, "build", "pedido", path)
		if dir != cwd {
			if err == nil || prompt != "" {
				t.Fatal("nota enviada a outro projeto")
			}
			continue
		}
		if err != nil || !strings.Contains(prompt, "nota privada") || !strings.HasSuffix(prompt, "pedido") {
			t.Fatal("nota ausente", err)
		}
	}
	for _, verb := range []string{"history", "metrics"} {
		got := command("", verb, "--session-dir", home, "S")
		if !json.Valid([]byte(got)) || strings.Contains(got, "privada") {
			t.Fatal("resposta inválida ou vazamento")
		}
	}
	if got := command("", "memory", "get", "build"); got != "\"nota privada\"\n" {
		t.Fatal("nota não persistiu")
	}
	command("", "memory", "delete", "build")
	if _, err := withNote(ctx, "build", "pedido", ""); err == nil {
		t.Fatal("nota excluída foi enviada")
	}
}
