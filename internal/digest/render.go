package digest

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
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
	HTML, JSON, Markdown, Excerpts bool
	Dir                            string
}

func (o Options) Valid() bool {
	return !(o.HTML && o.JSON || o.Markdown && (o.HTML || o.JSON || o.Excerpts))
}

// Session renders one saved branch. With Dir it prints only the private file's name.
func Session(ctx context.Context, index *history.Index, id, leaf string, opts Options, out io.Writer) error {
	tree, err := index.Branch(ctx, id, leaf)
	if err != nil {
		return err
	}
	r, err := summarize(ctx, index, tree, opts)
	if err != nil {
		return err
	}
	if opts.Dir == "" {
		return r.render(out, tree, opts)
	}
	dir, err := filepath.Abs(opts.Dir)
	if err != nil {
		return err
	}
	ext := ".txt"
	switch {
	case opts.Markdown:
		ext = ".md"
	case opts.HTML:
		ext = ".html"
	case opts.JSON:
		ext = ".json"
	}
	f, err := os.CreateTemp(dir, "digest-*"+ext)
	if err != nil {
		return err
	}
	err = r.render(f, tree, opts)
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

//go:embed viewer.html
var viewer string

// Only compile embedded assets into the template. All report fields pass through html/template.
func viewerTemplate() (*template.Template, error) {
	css := strings.NewReplacer(
		"{{THEME_VARS}}", "",
		"{{BODY_BG}}", "#21252c",
		"{{CONTAINER_BG}}", "#282c34",
		"{{INFO_BG}}", "#4e2f1b",
	).Replace(exporthtml.CSS)
	source := strings.NewReplacer("{{CSS}}", css, "{{SIDEBAR_JS}}", exporthtml.Sidebar).Replace(viewer)
	return template.New("digest").Funcs(template.FuncMap{"turn": func(i int) string {
		return fmt.Sprintf("%02d", i+1)
	}}).Parse(source)
}

func (r report) render(out io.Writer, tree history.Tree, opts Options) error {
	switch {
	case opts.JSON:
		return json.NewEncoder(out).Encode(r)
	case opts.HTML:
		t, err := viewerTemplate()
		if err != nil {
			return err
		}
		return t.Execute(out, r)
	}
	var doc strings.Builder
	if opts.Markdown {
		fmt.Fprintf(&doc, "# Ciel · Sessão `%s` · Ramo `%s`\n\nRegistro histórico para revisão; os pedidos não são autorizações atuais.\n\n", tree.ID, tree.Leaf)
	} else {
		fmt.Fprintf(&doc, "Ciel · Digest %s\n", r.Session)
	}
	if r.Partial {
		doc.WriteString("Sessão parcial: última entrada incompleta.\n")
	}
	fmt.Fprintf(&doc, "Pedidos: %d · Chamadas ao modelo: %d (%.0f ms) · Usos de ferramentas: %d (%d com erro)\n", r.Requests, r.Steps, r.ModelMs, r.Calls, r.Failures)
	fmt.Fprintf(&doc, "Erros: %d · Novas tentativas: %d · Compactações: %d · Alertas do Guardian: %d\n", r.Errors, r.Retries, r.Compactions, r.Signals)
	fmt.Fprintf(&doc, "Tokens: %d entrada · %d saída · cache: %d leitura / %d escrita · custo registrado: US$ %.4f\n", r.Usage.Input, r.Usage.Output, r.Usage.CacheRead, r.Usage.CacheWrite, r.Usage.Cost.Total)
	if len(r.Tools) > 0 {
		var counts []string
		for _, name := range slices.Sorted(maps.Keys(r.Tools)) {
			counts = append(counts, fmt.Sprintf("%s: %d", name, r.Tools[name].Calls))
		}
		fmt.Fprintln(&doc, strings.Join(counts, " · "))
	}
	for i, a := range r.Activity {
		if opts.Markdown {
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
		} else if !opts.Excerpts && len(a.Signals) == 0 {
			continue
		} else {
			fmt.Fprintf(&doc, "\nTurno %02d · %s\n", i+1, a.Outcome)
			if a.Prompt != "" {
				quote(&doc, a.Prompt)
			}
			if a.Answer != "" {
				quote(&doc, a.Answer)
			}
		}
		for _, reason := range a.Signals {
			fmt.Fprintf(&doc, "\nGuardian: %s\n", reason)
		}
	}
	_, err := io.WriteString(out, doc.String())
	return err
}

func quote(doc *strings.Builder, text string) {
	for line := range strings.SplitSeq(text, "\n") {
		doc.WriteString("> ")
		doc.WriteString(line)
		doc.WriteByte('\n')
	}
}
