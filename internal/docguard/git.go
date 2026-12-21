// Package docguard holds the rules of the documentation guard that Git hooks and CI run.
package docguard

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"slices"
	"strings"
)

// Finding is one problem in the content of a commit. Block stops the Git operation; the others only warn.
type Finding struct {
	Rule, Path, Message string
	Block               bool
}

// Git runs commands in one checkout. A failure is always an error: an unreadable repository must not pass.
type Git struct{ Dir string }

func (g Git) Run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = g.Dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

// Paths runs a command that prints names separated by NUL, so spaces and accents arrive unquoted.
func (g Git) Paths(ctx context.Context, args ...string) ([]string, error) {
	out, err := g.Run(ctx, args...)
	if err != nil || len(out) == 0 {
		return nil, err
	}
	names := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	slices.Sort(names)
	return slices.Compact(names), nil
}

// DiffOptions fix the format that Secrets reads, whatever the local Git configuration says.
var DiffOptions = []string{"-U0", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"}
