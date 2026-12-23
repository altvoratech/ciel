// Package docguard holds the rules of the documentation guard that Git hooks and CI run.
package docguard

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os/exec"
	"slices"
	"strconv"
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
	return g.feed(ctx, nil, args...)
}

func (g Git) feed(ctx context.Context, stdin io.Reader, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir, cmd.Stdin = g.Dir, stdin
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

// Tree is the content of one commit, or of the index when Rev is empty.
type Tree struct {
	Git
	Rev string
}

func (t Tree) Files(ctx context.Context) ([]string, error) {
	if t.Rev == "" {
		return t.Paths(ctx, "ls-files", "-z")
	}
	return t.Paths(ctx, "ls-tree", "-r", "--name-only", "-z", t.Rev)
}

// Read returns the content of the named files with one Git process.
func (t Tree) Read(ctx context.Context, names []string) (map[string][]byte, error) {
	rev := t.Rev + ":"
	if t.Rev == "" {
		rev = ":0:"
	}
	var requests strings.Builder
	for _, name := range names {
		requests.WriteString(rev + name + "\x00")
	}
	out, err := t.feed(ctx, strings.NewReader(requests.String()), "cat-file", "--batch", "-z")
	if err != nil {
		return nil, err
	}
	texts := make(map[string][]byte, len(names))
	for _, name := range names {
		// "<id> blob <size>", the content and a line feed, or "<request> missing".
		header, rest, _ := bytes.Cut(out, []byte{'\n'})
		fields := strings.Fields(string(header))
		size := -1
		if len(fields) == 3 && fields[1] == "blob" {
			size, _ = strconv.Atoi(fields[2])
		}
		if size < 0 || len(rest) <= size {
			return nil, fmt.Errorf("git cat-file: %s: %q", name, header)
		}
		texts[name], out = rest[:size], rest[size+1:]
	}
	return texts, nil
}

// DiffOptions fix the format that Secrets reads, whatever the local Git configuration says.
var DiffOptions = []string{"-U0", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"}
