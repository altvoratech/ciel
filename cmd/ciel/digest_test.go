package main

import (
	"encoding/base64"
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

// The HTML digest is the standard export viewer: the whole session tree travels
// in the base64 payload, while the digest report and the downloads carry the
// filtered dialogue. The terminal summary never prints conversation text.
type digestPayload struct {
	Header  struct{ ID string } `json:"header"`
	Entries []json.RawMessage   `json:"entries"`
	LeafID  string              `json:"leafId"`
	Digest  struct {
		Session                                                                 string
		Partial                                                                 bool
		Requests, Steps, Calls, Failures, Signals, Retries, Errors, Compactions int
		Usage                                                                   struct{ Input, Output int64 }
		Activity                                                                []struct {
			Entry          int
			EntryID        string
			Prompt, Answer string
			Outcome        string
			Signals        []string
		}
	} `json:"digest"`
	Downloads struct{ Markdown, JSON string } `json:"downloads"`
}

func decodeDigest(t *testing.T, html string) digestPayload {
	t.Helper()
	const open = `<script id="session-data" type="application/json">`
	start := strings.Index(html, open)
	if start == -1 {
		t.Fatal("visualizador sem os dados da sessão")
	}
	rest := html[start+len(open):]
	end := strings.Index(rest, "</script>")
	if end == -1 {
		t.Fatal("dados da sessão sem fechamento")
	}
	decoded, err := base64.StdEncoding.DecodeString(rest[:end])
	if err != nil {
		t.Fatal(err)
	}
	var payload digestPayload
	if err := json.Unmarshal(decoded, &payload); err != nil {
		t.Fatal(err)
	}
	return payload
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

	// The terminal summary carries only counters and Guardian signals.
	plain := command()
	if !strings.Contains(plain, "Usos de ferramentas: 4") || command("private-id") != plain {
		t.Fatal(plain)
	}
	for _, private := range []string{"private-", canary, "Outro ramo", "bad()", "Resposta final", "Corrigido", "person"} {
		if strings.Contains(plain, private) {
			t.Fatalf("texto privado no resumo: %s", private)
		}
	}
	if !strings.Contains(plain, "falhas consecutivas") || !strings.Contains(plain, "mesmos argumentos") {
		t.Fatal("alerta incorreto")
	}

	html := command("--html")
	for _, part := range []string{
		`id="session-data"`, "downloadSessionJson", "digest-panel", "pi-share:v1:sidebar-width",
		`<title>Session Export</title>`, "Content-Security-Policy",
	} {
		if !strings.Contains(html, part) {
			t.Fatalf("visualizador incompleto: %s", part)
		}
	}
	// Everything private travels base64-encoded; nothing leaks into the raw HTML.
	for _, private := range []string{"private-id", canary, "Outro ramo", "<script>bad()"} {
		if strings.Contains(html, private) {
			t.Fatalf("texto privado no HTML: %s", private)
		}
	}

	payload := decodeDigest(t, html)
	if payload.Header.ID != "private-id" || payload.LeafID != "i" || len(payload.Entries) != 17 {
		t.Fatalf("transcrição incorreta: %+v", payload.Header)
	}
	// The embedded session is the unfiltered export; the branch "b" is part of the tree.
	if !strings.Contains(string(payload.Entries[1]), "Outro ramo") {
		t.Fatal("árvore incompleta no visualizador")
	}
	r := payload.Digest
	if !r.Partial || r.Requests != 2 || r.Steps != 7 || r.Calls != 4 || r.Failures != 4 ||
		r.Signals != 2 || r.Retries != 1 || r.Errors != 5 || r.Compactions != 1 ||
		r.Usage.Input != 12 || r.Usage.Output != 4 || len(r.Activity) != 2 {
		t.Fatalf("relatório incorreto: %+v", r)
	}
	if r.Activity[0].EntryID != "a" || !strings.Contains(r.Activity[0].Answer, "Resposta final") ||
		strings.Contains(r.Activity[0].Answer, canary) {
		t.Fatalf("turno 1 incorreto: %+v", r.Activity[0])
	}
	if r.Activity[1].EntryID != "f" || r.Activity[1].Answer != "" ||
		r.Activity[1].Prompt != "Corrigido "+strings.Repeat("é", 300) {
		t.Fatalf("turno 2 incorreto: %+v", r.Activity[1])
	}

	// The downloads are pre-rendered by Go: the Markdown keeps the filtered
	// dialogue, and the JSON is the report itself.
	md := payload.Downloads.Markdown
	for _, private := range []string{canary, "Outro ramo", "person"} {
		if strings.Contains(md, private) {
			t.Fatalf("conteúdo excluído no diálogo: %s", private)
		}
	}
	if !strings.Contains(md, "> ## Título") || !strings.Contains(md, strings.Repeat("é", 300)) || !strings.Contains(md, "Sem resposta final") {
		t.Fatal(md)
	}
	var report struct{ Requests int }
	if err := json.Unmarshal([]byte(payload.Downloads.JSON), &report); err != nil || report.Requests != 2 {
		t.Fatalf("JSON do relatório inválido: %v", err)
	}

	// A branch digest scopes the report and the viewer leaf, not the embedded tree.
	other := decodeDigest(t, command("--html", "--branch", "b", "private-id"))
	if other.LeafID != "b" || len(other.Digest.Activity) != 1 || other.Digest.Activity[0].Answer != "Outro ramo" {
		t.Fatalf("ramo incorreto: %+v", other.Digest)
	}
	if !strings.Contains(other.Downloads.Markdown, "Outro ramo") || strings.Contains(other.Downloads.Markdown, "Resposta final") {
		t.Fatal(other.Downloads.Markdown)
	}

	file := strings.TrimSpace(command("--dir", dir, "--html"))
	got, err := os.ReadFile(file)
	if err != nil || string(got) != html || filepath.Ext(file) != ".html" {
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
