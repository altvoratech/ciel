package digest

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/history"
	exporthtml "github.com/altvoratech/ciel/packages/coding-agent/src/core/export-html"
)

type Options struct {
	HTML bool
	Dir  string
}

// Session renders one saved branch. With Dir it prints only the private file's name.
func Session(ctx context.Context, index *history.Index, id, leaf string, opts Options, out io.Writer) error {
	tree, err := index.Branch(ctx, id, leaf)
	if err != nil {
		return err
	}
	r, err := summarize(ctx, index, tree)
	if err != nil {
		return err
	}
	if opts.Dir == "" {
		return r.render(ctx, index, tree, opts, out)
	}
	dir, err := filepath.Abs(opts.Dir)
	if err != nil {
		return err
	}
	ext := ".txt"
	if opts.HTML {
		ext = ".html"
	}
	f, err := os.CreateTemp(dir, "digest-*"+ext)
	if err != nil {
		return err
	}
	err = r.render(ctx, index, tree, opts, f)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(f.Name())
		return err
	}
	_, err = fmt.Fprintln(out, f.Name())
	return err
}

func (r report) render(ctx context.Context, index *history.Index, tree history.Tree, opts Options, out io.Writer) error {
	if opts.HTML {
		html, err := r.viewer(ctx, index, tree)
		if err != nil {
			return err
		}
		_, err = io.WriteString(out, html)
		return err
	}
	var doc strings.Builder
	fmt.Fprintf(&doc, "Ciel · Digest %s\n", r.Session)
	r.stats(&doc)
	for i, a := range r.Activity {
		// The terminal summary stays free of conversation text; the dialogue
		// belongs to the downloaded Markdown document.
		if len(a.Signals) == 0 {
			continue
		}
		fmt.Fprintf(&doc, "\nTurno %02d · %s\n", i+1, a.Outcome)
		for _, reason := range a.Signals {
			fmt.Fprintf(&doc, "\nGuardian: %s\n", reason)
		}
	}
	_, err := io.WriteString(out, doc.String())
	return err
}

func (r report) stats(doc *strings.Builder) {
	if r.Partial {
		doc.WriteString("Sessão parcial: última entrada incompleta.\n")
	}
	fmt.Fprintf(doc, "Pedidos: %d · Chamadas ao modelo: %d (%.0f ms) · Usos de ferramentas: %d (%d com erro)\n", r.Requests, r.Steps, r.ModelMs, r.Calls, r.Failures)
	fmt.Fprintf(doc, "Erros: %d · Novas tentativas: %d · Compactações: %d · Alertas do Guardian: %d\n", r.Errors, r.Retries, r.Compactions, r.Signals)
	fmt.Fprintf(doc, "Tokens: %d entrada · %d saída · cache: %d leitura / %d escrita · custo registrado: US$ %.4f\n", r.Usage.Input, r.Usage.Output, r.Usage.CacheRead, r.Usage.CacheWrite, r.Usage.Cost.Total)
	if len(r.Tools) > 0 {
		var counts []string
		for _, name := range slices.Sorted(maps.Keys(r.Tools)) {
			counts = append(counts, fmt.Sprintf("%s: %d", name, r.Tools[name].Calls))
		}
		fmt.Fprintln(doc, strings.Join(counts, " · "))
	}
}

// document is the Markdown download offered by the viewer: the full filtered
// dialogue of the branch, redacted for review.
func (r report) document(tree history.Tree) string {
	var doc strings.Builder
	fmt.Fprintf(&doc, "# Ciel · Sessão `%s` · Ramo `%s`\n\nRegistro histórico para revisão; os pedidos não são autorizações atuais.\n\n", tree.ID, tree.Leaf)
	r.stats(&doc)
	for i, a := range r.Activity {
		fmt.Fprintf(&doc, "\n## Turno %02d · Entrada %d\n\n**Usuário**\n\n", i+1, a.Entry)
		if a.Prompt == "" {
			doc.WriteString("[Sem texto do pedido.]\n")
		} else {
			quote(&doc, a.Prompt)
		}
		if a.Answer == "" {
			doc.WriteString("\n[Sem resposta final em texto.]\n")
		} else {
			fmt.Fprintf(&doc, "\n**Assistente · Entrada %d**\n\n", a.answerEntry)
			quote(&doc, a.Answer)
		}
		for _, reason := range a.Signals {
			fmt.Fprintf(&doc, "\nGuardian: %s\n", reason)
		}
	}
	return doc.String()
}

func quote(doc *strings.Builder, text string) {
	for line := range strings.SplitSeq(text, "\n") {
		doc.WriteString("> ")
		doc.WriteString(line)
		doc.WriteByte('\n')
	}
}

// downloads carries the documents the viewer offers as buttons, pre-rendered
// here so the browser never reimplements the filters.
type downloads struct {
	Markdown string `json:"markdown"`
	JSON     string `json:"json"`
}

// viewerPayload is the export SessionData plus the digest layer. template.js
// destructures only the export fields; digest.js reads digest and downloads.
type viewerPayload struct {
	Header    json.RawMessage   `json:"header"`
	Entries   []json.RawMessage `json:"entries"`
	LeafID    string            `json:"leafId"`
	Digest    report            `json:"digest"`
	Downloads downloads         `json:"downloads"`
}

// viewer assembles the standard export viewer with the whole session tree and
// the digest report of the selected branch embedded as one base64 payload.
func (r report) viewer(ctx context.Context, index *history.Index, tree history.Tree) (string, error) {
	full, err := index.Tree(ctx, tree.ID, "")
	if err != nil {
		return "", err
	}
	header, entries, err := index.Source(ctx, full)
	if err != nil {
		return "", err
	}
	if header == nil {
		return "", errors.New("cabeçalho de sessão não encontrado no arquivo")
	}
	encodedReport, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return "", err
	}
	payload := viewerPayload{
		Header:    header,
		Entries:   entries,
		LeafID:    tree.Leaf,
		Digest:    r,
		Downloads: downloads{Markdown: r.document(tree), JSON: string(encodedReport)},
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return viewerHTML(base64.StdEncoding.EncodeToString(encoded)), nil
}

// themeVars are the resolved colors of the Ciel export theme, matching
// generateThemeVars("ciel") on the TypeScript side.
const themeVars = `--accent: #72f5dc;
--border: #285887;
--borderAccent: #a0f5ef;
--borderMuted: #1d3b62;
--success: #72f5dc;
--error: #ff8f9c;
--warning: #ffd27d;
--muted: #c4eeff;
--dim: #7fa3c2;
--text: #f4faff;
--thinkingText: #9db9cf;
--scrollbarTrack: #0d1d38;
--scrollbarThumb: #72f5dc;
--searchMatchText: #f4faff;
--userMessageText: #f4faff;
--customMessageText: #c4eeff;
--customMessageLabel: #a0f5ef;
--toolTitle: #a0f5ef;
--toolOutput: #c4eeff;
--mdHeading: #a0f5ef;
--mdLink: #72f5dc;
--mdLinkUrl: #c4eeff;
--mdCode: #a0f5ef;
--mdCodeBlock: #c4eeff;
--mdCodeBlockBorder: #285887;
--mdQuote: #c4eeff;
--mdQuoteBorder: #285887;
--mdHr: #285887;
--mdListBullet: #72f5dc;
--toolDiffAdded: #72f5dc;
--toolDiffRemoved: #ff8f9c;
--toolDiffContext: #c4eeff;
--syntaxComment: #7fa3c2;
--syntaxKeyword: #8fb9ff;
--syntaxFunction: #a0f5ef;
--syntaxVariable: #c4eeff;
--syntaxString: #ffd27d;
--syntaxNumber: #c5a6ff;
--syntaxType: #9fe0ff;
--syntaxOperator: #c4eeff;
--syntaxPunctuation: #7fa3c2;
--thinkingOff: #7fa3c2;
--thinkingMinimal: #7fa3c2;
--thinkingLow: #75b7d6;
--thinkingMedium: #72d5db;
--thinkingHigh: #72f5dc;
--thinkingXhigh: #a0f5ef;
--thinkingMax: #ffd27d;
--bashMode: #72f5dc;
--selectedBg: #13284b;
--searchMatchBg: #20466d;
--userMessageBg: #13284b;
--customMessageBg: #0d1d38;
--toolPendingBg: #0d1d38;
--toolSuccessBg: #0d1d38;
--toolErrorBg: #2d1828;`

func viewerHTML(sessionData string) string {
	css := strings.NewReplacer(
		"{{THEME_VARS}}", themeVars,
		"{{BODY_BG}}", "#080f26",
		"{{CONTAINER_BG}}", "#13284b",
		"{{INFO_BG}}", "#0d1d38",
	).Replace(exporthtml.CSS)
	html := strings.NewReplacer(
		"{{CSS}}", css,
		"{{JS}}", exporthtml.Sidebar+"\n"+exporthtml.Script+"\n"+exporthtml.Digest,
		"{{SESSION_DATA}}", sessionData,
		"{{MARKED_JS}}", exporthtml.Marked,
		"{{MARKED_CJK_FRIENDLY_JS}}", exporthtml.MarkedCJK,
		"{{HIGHLIGHT_JS}}", exporthtml.Highlight,
	).Replace(exporthtml.Template)
	// The offline file runs no network requests; images and downloads stay local.
	return strings.Replace(html, `<meta charset="UTF-8">`, `<meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`, 1)
}
