package policy

import (
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// WriteDirectory returns the parent of the canonical target inspected by
// Evaluate. Never derive a grant from shell text or from a caller-supplied scope.
func WriteDirectory(call Call, findings []Finding) string {
	if call.Mode != "build" || !call.Builtin || call.Destructive || (call.Tool != "write" && call.Tool != "edit") ||
		len(findings) != 1 || findings[0].Outcome != Ask || findings[0].Rule != "fora-do-projeto" {
		return ""
	}
	path := findings[0].Detail
	if !filepath.IsAbs(path) || !utf8.ValidString(path) || strings.ContainsRune(path, '\x00') || protectedPath(path) || protectedPath(call.Path) {
		return ""
	}
	dir := filepath.Dir(path)
	home, err := os.UserHomeDir()
	if err != nil || inside(home, dir) || inside(call.Profile, dir) || inside(call.Cwd, dir) || dir == filepath.Dir(dir) {
		return ""
	}
	return dir
}
