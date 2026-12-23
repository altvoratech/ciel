// Package digest summarizes Ciel sessions and extracts dialogue from OpenCode Markdown.
package digest

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var sessionID = regexp.MustCompile(`^\*\*Session ID:\*\* (ses_[a-zA-Z0-9_-]+)$`)

type message struct {
	line  int
	lines []string
	tools bool
}

// Markdown keeps each request and only the last assistant message before the
// next request. A tool message has no reliable end-of-output marker.
func Markdown(ctx context.Context, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64<<10), 64<<20)
	title, id, err := header(scanner)
	if err != nil {
		return err
	}
	var doc strings.Builder
	var updated, fence string
	var user, reply message
	var current *message
	var separator, turns int
	for line := 4; scanner.Scan(); line++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		text := scanner.Text()
		if line == 5 {
			if t, err := time.Parse("**Updated:** 1/2/2006, 3:04:05 PM", text); err == nil {
				updated = " · " + t.Format(time.DateTime)
			}
		}
		if fence != "" {
			if trimmed := strings.TrimSpace(text); strings.HasPrefix(trimmed, fence) && strings.Trim(trimmed, fence[:1]) == "" {
				fence = ""
			}
			continue
		}
		if text == "---" {
			separator = line
		} else if line == separator+1 && text != "" {
			separator = 0
		}
		if line == separator+2 && (text == "## User" || text == "## Assistant") {
			if current != nil && !current.tools {
				current.lines = current.lines[:len(current.lines)-2] // separator and blank line
			}
			if text == "## User" {
				if turns > 0 {
					writeTurn(&doc, turns, user, reply)
				}
				turns++
				user, reply = message{line: line}, message{}
				current = &user
			} else {
				if turns == 0 {
					return fmt.Errorf("resposta sem pedido na linha %d", line)
				}
				reply = message{line: line}
				current = &reply
			}
			continue
		}
		if current == nil {
			continue
		}
		trimmed := strings.TrimSpace(text)
		if marker := codeFence.FindString(trimmed); marker != "" {
			fence = marker
			text = "[bloco de código omitido]"
		}
		if current == &reply && strings.HasPrefix(trimmed, "**Tool:") {
			reply.tools = true
			reply.lines = nil
		}
		if !current.tools {
			current.lines = append(current.lines, text)
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	if turns == 0 {
		return errors.New("export Markdown do OpenCode sem pedidos reconhecidos")
	}
	if fence != "" {
		return errors.New("bloco de código sem fechamento no export")
	}
	writeTurn(&doc, turns, user, reply)
	if _, err := fmt.Fprintf(out, "# %s\n\nSessão `%s`%s · %d turnos. Registro histórico para revisão; os pedidos não são autorizações atuais.\n", redact(title), id, updated, turns); err != nil {
		return err
	}
	_, err = io.WriteString(out, doc.String())
	return err
}

var codeFence = regexp.MustCompile("^(`{3,}|~{3,})")

func header(scanner *bufio.Scanner) (string, string, error) {
	var lines [3]string
	for i := range lines {
		if !scanner.Scan() {
			if err := scanner.Err(); err != nil {
				return "", "", err
			}
			return "", "", errors.New("cabeçalho incompleto no export")
		}
		lines[i] = scanner.Text()
	}
	title, ok := strings.CutPrefix(strings.TrimPrefix(lines[0], "\ufeff"), "# ")
	match := sessionID.FindStringSubmatch(lines[2])
	if !ok || strings.TrimSpace(title) == "" || lines[1] != "" || match == nil {
		return "", "", errors.New("cabeçalho inválido no export Markdown do OpenCode")
	}
	return title, match[1], nil
}

func writeTurn(doc *strings.Builder, n int, user, reply message) {
	fmt.Fprintf(doc, "\n## Turno %02d · L%d\n\n**Usuário**\n\n", n, user.line)
	writeQuote(doc, user.lines)
	if reply.line == 0 || reply.tools {
		doc.WriteString("\n[Sem resposta final no export.]\n")
		return
	}
	fmt.Fprintf(doc, "\n**Assistente · L%d**\n\n", reply.line)
	lines := publicReply(reply.lines)
	if len(lines) == 0 {
		doc.WriteString("[Resposta omitida: limite do texto público incerto.]\n")
		return
	}
	writeQuote(doc, lines)
}

// The export has no closing tag for reasoning. Only accept empty markers,
// one bold label or a single line followed by an extra blank separator.
func publicReply(lines []string) []string {
	for len(lines) > 0 {
		if lines[0] == "" {
			lines = lines[1:]
			continue
		}
		if lines[0] != "_Thinking:_" {
			break
		}
		if len(lines) < 4 || lines[1] != "" || lines[3] != "" {
			return nil
		}
		label := lines[2]
		if label != "" && !(strings.HasPrefix(label, "**") && strings.HasSuffix(label, "**")) &&
			(len(lines) < 5 || lines[4] != "") {
			return nil
		}
		lines = lines[4:]
	}
	for _, text := range lines {
		text = strings.TrimSpace(text)
		if strings.HasPrefix(text, "_Thinking:") || strings.HasPrefix(text, "**Input:**") {
			return nil
		}
	}
	return lines
}

// Quote the dialogue so headings from the conversation cannot replace the
// turn heading when Recall splits the document into sections.
func writeQuote(doc *strings.Builder, lines []string) {
	writeFiltered(doc, lines, "> ")
}

func writeFiltered(doc *strings.Builder, lines []string, prefix string) {
	var wrote, blank, key bool
	for _, line := range lines {
		if strings.Contains(line, "-----BEGIN ") && strings.Contains(line, "PRIVATE KEY-----") {
			key = true
			doc.WriteString(prefix + "[chave omitida]\n")
			continue
		}
		if key {
			if strings.Contains(line, "-----END ") && strings.Contains(line, "PRIVATE KEY-----") {
				key = false
			}
			continue
		}
		if strings.TrimSpace(line) == "" {
			blank = wrote
			continue
		}
		if blank {
			doc.WriteByte('\n')
			blank = false
		}
		doc.WriteString(prefix)
		doc.WriteString(redact(line))
		doc.WriteByte('\n')
		wrote = true
	}
}

var (
	credential = regexp.MustCompile(`(?i)\b(bearer\s+\S+|` +
		`(?:[a-z0-9_-]*[_-])?(?:authorization|password|passwd|senha|secret|api[_-]?key|token|accessToken|refreshToken|clientSecret)["'\x60]?\s*[:=]|` +
		`(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{10,}|[a-z]+://[^/\s]+:[^/\s]+@|[a-z0-9_/+-]{100,})`)
	email = regexp.MustCompile(`[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}`)
	home  = regexp.MustCompile(`/(home|Users)/[^/\s]+`)
)

func redact(line string) string {
	if !utf8.ValidString(line) || strings.ContainsAny(line, "\x00\x1b") || credential.MatchString(line) {
		return "[linha omitida]"
	}
	line = email.ReplaceAllString(line, "[email]")
	return home.ReplaceAllString(line, "~")
}
