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

// themeVars are the resolved colors of the Pi dark export theme, the same
// values generateThemeVars() injects on the TypeScript side.
const themeVars = `--accent: #a798d7;
--border: #5fa8cc;
--borderAccent: #a08ed5;
--borderMuted: #768186;
--success: #68b78d;
--error: #ea7f81;
--warning: #cd9a22;
--muted: #9da5a9;
--dim: #7e888e;
--text: #dee0e1;
--thinkingText: #96a0a4;
--scrollbarTrack: #484e52;
--scrollbarThumb: #97a0a5;
--searchMatchText: #9da5a9;
--userMessageText: #dee0e1;
--customMessageText: #9da5a9;
--customMessageLabel: #a798d7;
--toolTitle: #dee0e1;
--toolOutput: #9da5a9;
--mdHeading: #cd9a22;
--mdLink: #69add0;
--mdLinkUrl: #9da5a9;
--mdCode: #a798d7;
--mdCodeBlock: #68b78d;
--mdCodeBlockBorder: #9da5a9;
--mdQuote: #9da5a9;
--mdQuoteBorder: #9da5a9;
--mdHr: #9da5a9;
--mdListBullet: #a798d7;
--toolDiffAdded: #68b78d;
--toolDiffRemoved: #ea7f81;
--toolDiffContext: #9da5a9;
--syntaxComment: #9da5a9;
--syntaxKeyword: #69add0;
--syntaxFunction: #cd9a22;
--syntaxVariable: #5db3ba;
--syntaxString: #de8d5a;
--syntaxNumber: #68b78d;
--syntaxType: #a798d7;
--syntaxOperator: #9da5a9;
--syntaxPunctuation: #9da5a9;
--thinkingOff: #6c767b;
--thinkingMinimal: #68808d;
--thinkingLow: #5489a4;
--thinkingMedium: #6185cc;
--thinkingHigh: #9776e5;
--thinkingXhigh: #de54c1;
--thinkingMax: #fe5462;
--bashMode: #5eb286;
--selectedBg: #213b49;
--searchMatchBg: #4e2f1b;
--userMessageBg: #213b49;
--customMessageBg: #3a3055;
--toolPendingBg: #34383a;
--toolSuccessBg: #254131;
--toolErrorBg: #5b282a;`

func viewerHTML(sessionData string) string {
	css := strings.NewReplacer(
		"{{THEME_VARS}}", themeVars,
		"{{BODY_BG}}", "#21252c",
		"{{CONTAINER_BG}}", "#282c34",
		"{{INFO_BG}}", "#4e2f1b",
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
