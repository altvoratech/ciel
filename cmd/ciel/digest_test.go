package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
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
	for _, args := range [][]string{{"digest", "--html", "--json"}, {"digest", "--markdown", "--excerpts"}, {"digest", path, "-"}, {"digest", dir + "/ausente"}} {
		if err := run(args); err == nil {
			t.Fatal("argumentos inválidos aceitos")
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "profile")); !os.IsNotExist(err) {
		t.Fatal("digest criou um perfil")
	}
}

func TestSessionDigest(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CIEL_CODING_AGENT_DIR", filepath.Join(dir, "profile"))
	t.Setenv("CIEL_CODING_AGENT_SESSION_DIR", dir)
	var src strings.Builder
	const stamp = `"timestamp":"2026-12-17T12:00:00Z"`
	fmt.Fprintf(&src, `{"type":"session","version":3,"id":"private-id","cwd":%q,%s}`+"\n\n", cwd, stamp)
	entry := func(id, parent, data string) {
		p := "null"
		if parent != "" {
			p = fmt.Sprintf("%q", parent)
		}
		fmt.Fprintf(&src, `{"id":%q,"parentId":%s,%s,%s}`+"\r\n", id, p, stamp, data)
	}
	entry("a", "", `"type":"message","message":{"role":"user","content":"Nota do projeto (contexto): hidden-note\n\n<file name=\"hidden-file\">\nhidden-data\n</file>\n<skill name=\"hidden-skill\" location=\"hidden-path\">\nhidden-body\n</skill>\n\nPedido <script>bad()</script>\npassword=hidden-key\n/home/person/file"}`)
	entry("b", "a", `"type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Outro ramo"}],"usage":{"output":999}}`)
	entry("c", "a", `"type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"hidden-error","usage":{"input":9}}`)
	parent := "c"
	for n := range 4 {
		args := `{"path":"hidden-path","offset":1}`
		if n%2 == 1 {
			args = `{"offset":1,"path":"hidden-path"}`
		}
		call, result := fmt.Sprintf("call%d", n), fmt.Sprintf("result%d", n)
		entry(call, parent, fmt.Sprintf(`"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"text","text":"hidden-intermediate"},{"type":"toolCall","name":"read","id":%q,"arguments":%s}]}`, call, args))
		entry(result, call, fmt.Sprintf(`"type":"message","message":{"role":"toolResult","toolName":"read","toolCallId":%q,"isError":true,"content":"hidden-output"}`, call))
		parent = result
	}
	entry("d", parent, `"type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"thinking","thinking":"hidden-thinking"},{"type":"text","text":"Resposta final\n~~~ts\nhidden-code\n~~~\n## Título"}],"usage":{"output":4,"cost":{"total":0.2}}}`)
	entry("e", "d", `"type":"compaction","firstKeptEntryId":"d","summary":"hidden-summary","usage":{"input":3}`)
	entry("f", "e", `"type":"message","message":{"role":"user","content":[{"type":"text","text":"hidden-original"},{"type":"image","data":"hidden-image"}]}`)
	entry("g", "f", `"type":"message","message":{"role":"assistant","stopReason":"stop","content":"hidden-removed"}`)
	entry("h", "g", `"type":"context_edit","targetId":"f","replacement":{"content":"Corrigido `+strings.Repeat("é", 300)+`"}`)
	entry("i", "h", `"type":"context_edit","targetId":"g","replacement":null`)
	src.WriteString(`{"type":"message"`)
	path := filepath.Join(dir, "private-session.jsonl")
	// Use a unique canary: the shared export stylesheet itself contains "show-hidden-messages".
	const canary = "digest-secret-"
	if err := os.WriteFile(path, []byte(strings.ReplaceAll(src.String(), "hidden-", canary)), 0600); err != nil {
		t.Fatal(err)
	}
	command := func(args ...string) string {
		t.Helper()
		var out strings.Builder
		if err := local(t.Context(), append([]string{"digest"}, args...), nil, &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	if plain := command(); !strings.Contains(plain, "Usos de ferramentas: 4") || command("private-id") != plain {
		t.Fatal(plain)
	}
	for _, data := range []string{command(), command("--json"), command("--html")} {
		for _, private := range []string{"private-", canary, "Outro ramo", "bad()", "Resposta final", "Corrigido", "person"} {
			if strings.Contains(data, private) {
				t.Fatalf("texto privado no resumo: %s", private)
			}
		}
		if !strings.Contains(data, "falhas consecutivas") || strings.Contains(data, "mesmos argumentos") {
			t.Fatal("alerta incorreto")
		}
	}
	private := command("--json", "--excerpts")
	var report struct {
		Partial                                                                 bool
		Requests, Steps, Calls, Failures, Signals, Retries, Errors, Compactions int
		Usage                                                                   struct{ Input, Output int }
		Activity                                                                []struct{ Prompt, Answer string }
	}
	if err := json.Unmarshal([]byte(private), &report); err != nil {
		t.Fatal(err)
	}
	if !report.Partial || report.Requests != 2 || report.Steps != 7 || report.Calls != 4 || report.Failures != 4 ||
		report.Signals != 2 || report.Retries != 1 || report.Errors != 5 || report.Compactions != 1 ||
		report.Usage.Input != 12 || report.Usage.Output != 4 || len(report.Activity) != 2 ||
		!strings.Contains(report.Activity[0].Answer, "Resposta final") || len([]rune(report.Activity[1].Prompt)) != 241 ||
		report.Activity[1].Answer != "" {
		t.Fatal(private)
	}
	html := command("--html", "--excerpts")
	for _, part := range []string{`href="#turno-02"`, `id="turno-02"`, `data-filter="alert"`, "pi-share:v1:sidebar-width", "Corrigido"} {
		if !strings.Contains(html, part) {
			t.Fatalf("visualizador incompleto: %s", part)
		}
	}
	if strings.Contains(html, `id="session-data"`) || strings.Contains(html, "downloadSessionJson") {
		t.Fatal("digest incorporou a transcrição do export")
	}
	if strings.Contains(html, "<script>bad()") || !strings.Contains(html, "&lt;script&gt;bad()") {
		t.Fatal("HTML não escapado")
	}
	md := command("--markdown")
	for _, data := range []string{private, html, md} {
		if strings.Contains(data, canary) || strings.Contains(data, "Outro ramo") || strings.Contains(data, "person") {
			t.Fatal("conteúdo excluído no diálogo")
		}
	}
	if !strings.Contains(md, "> ## Título") || !strings.Contains(md, strings.Repeat("é", 300)) || !strings.Contains(md, "Sem resposta final") {
		t.Fatal(md)
	}
	other := command("--markdown", "--branch", "b", "private-id")
	if !strings.Contains(other, "Outro ramo") || strings.Contains(other, "Resposta final") {
		t.Fatal(other)
	}
	file := strings.TrimSpace(command("--dir", dir, "--markdown"))
	got, err := os.ReadFile(file)
	if err != nil || string(got) != md || filepath.Ext(file) != ".md" {
		t.Fatalf("arquivo incorreto: %s, %v", file, err)
	}
	if info, err := os.Stat(file); err != nil || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		t.Fatal("permissões do digest")
	}
	for _, args := range [][]string{{"digest", "missing"}, {"digest", "--branch", "missing"}} {
		if err := run(args); err == nil {
			t.Fatalf("seleção inválida: %q", args)
		}
	}
}
