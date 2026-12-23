package docguard

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Ported from scripts/secret_rules.py of editorial-manager.
var (
	exampleNames   = []string{".env.example", ".env.sample", ".env.template"}
	secretNames    = []string{".env", "id_rsa", "id_ed25519", "id_ecdsa", "credentials.json", ".netrc", ".pgpass"}
	secretPatterns = []string{"*.env", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", ".env.*", "service-account*.json"}
	unscanned      = []string{"package-lock.json", "go.sum", "Cargo.lock"}
	secretRules    = []struct {
		name    string
		pattern *regexp.Regexp
		block   bool
	}{
		{"chave privada", regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`), true},
		{"chave de API do Google", regexp.MustCompile(`AIza[0-9A-Za-z_\-]{35}`), true},
		{"chave sk-", regexp.MustCompile(`\bsk-[A-Za-z0-9_\-]{24,}`), true},
		// Documents show example addresses with a fake password.
		{"URL de banco com senha", regexp.MustCompile(`postgres(?:ql)?://[^:\s/@<>$]+:[^@\s<>${}]{4,}@`), false},
	}
	hunkHeader = regexp.MustCompile(`^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)
)

// allowMark is the same mark that gitleaks accepts in CI.
const allowMark = "gitleaks:allow"

func secretName(name string) bool {
	base := path.Base(name)
	if slices.Contains(exampleNames, base) {
		return false
	}
	return slices.Contains(secretNames, base) || slices.ContainsFunc(secretPatterns, func(pattern string) bool {
		ok, _ := path.Match(pattern, base)
		return ok
	})
}

// diffName decodes a name in a diff header: quoted when it has special characters, else followed by a tab when it has spaces.
func diffName(s, prefix string) string {
	if strings.HasPrefix(s, `"`) {
		if name, err := strconv.Unquote(s); err == nil {
			s = name
		}
	}
	return strings.TrimPrefix(strings.TrimSuffix(s, "\t"), prefix)
}

// gitName reads "a/X b/X". Both sides are equal unless the file was renamed, and then "rename to" gives the name.
func gitName(s string) string {
	if i := strings.LastIndex(s, ` "b/`); i >= 0 {
		return diffName(s[i+1:], "b/")
	}
	return diffName(s[len(s)/2+1:], "b/")
}

// Secrets checks the names and the added lines of a unified diff made with DiffOptions. Findings never hold the value.
func Secrets(diff []byte) []Finding {
	var found []Finding
	name, deleted := "", false
	number := 0
	// Lines left in the hunk. An added line can look like a header, so only the counts tell them apart.
	removed, added := 0, 0
	finish := func() {
		if name != "" && !deleted && secretName(name) {
			found = append(found, Finding{"segredos", name, "nome de arquivo de segredo", true})
		}
	}
	for line := range strings.Lines(string(diff)) {
		line = strings.TrimSuffix(line, "\n")
		if removed > 0 || added > 0 {
			switch {
			case strings.HasPrefix(line, "-"):
				removed--
			case strings.HasPrefix(line, "+"):
				added--
				found = append(found, scanLine(name, number, line[1:])...)
				number++
			case strings.HasPrefix(line, `\`):
			default:
				removed--
				added--
				number++
			}
			continue
		}
		if match := hunkHeader.FindStringSubmatch(line); match != nil {
			removed, added = 1, 1
			if match[1] != "" {
				removed, _ = strconv.Atoi(match[1])
			}
			number, _ = strconv.Atoi(match[2])
			if match[3] != "" {
				added, _ = strconv.Atoi(match[3])
			}
			continue
		}
		if rest, ok := strings.CutPrefix(line, "diff --git "); ok {
			finish()
			name, deleted = gitName(rest), false
		} else if rest, ok := strings.CutPrefix(line, "rename to "); ok {
			name = diffName(rest, "")
		} else if strings.HasPrefix(line, "deleted file mode ") {
			deleted = true
		}
	}
	finish()
	return found
}

func scanLine(name string, number int, text string) []Finding {
	if slices.Contains(unscanned, path.Base(name)) || slices.Contains(exampleNames, path.Base(name)) || strings.Contains(text, allowMark) {
		return nil
	}
	var found []Finding
	for _, rule := range secretRules {
		if rule.pattern.MatchString(text) {
			found = append(found, Finding{"segredos", name, fmt.Sprintf("possível %s na linha %d", rule.name, number), rule.block})
		}
	}
	return found
}
