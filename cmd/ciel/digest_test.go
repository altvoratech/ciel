package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDigestFromPipeAndFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CIEL_CODING_AGENT_DIR", filepath.Join(dir, "profile"))
	t.Setenv("CIEL_PACKAGE_DIR", dir)
	src := "# Sessão\n\n**Session ID:** ses_abc\n\n---\n\n## User\n\nPergunta\n\n---\n\n## Assistant\n\nResposta."
	path := filepath.Join(dir, "export.md")
	if err := os.WriteFile(path, []byte(src), 0600); err != nil {
		t.Fatal(err)
	}
	var pipe, file strings.Builder
	if err := local(t.Context(), []string{"digest", "-"}, strings.NewReader(src), &pipe); err != nil {
		t.Fatal(err)
	}
	if err := local(t.Context(), []string{"digest", path}, nil, &file); err != nil {
		t.Fatal(err)
	}
	if pipe.String() != file.String() || !strings.Contains(file.String(), "Resposta.") {
		t.Fatal("resultado inconsistente")
	}
	for _, args := range [][]string{{"digest"}, {"digest", path, "-"}, {"digest", dir + "/ausente"}} {
		if err := run(args); err == nil {
			t.Fatal("argumentos inválidos aceitos")
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "profile")); !os.IsNotExist(err) {
		t.Fatal("digest criou um perfil")
	}
}
