// Documentation guard for Git hooks and CI. It reads what Git will record, not the shared working tree.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"

	"github.com/altvoratech/ciel/internal/docguard"
)

const usage = "uso: ciel-docguard pre-commit"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	os.Exit(run(ctx, ".", os.Args[1:], os.Stdin, os.Stderr))
}

// run returns the exit status. Any failure to check blocks the operation.
func run(ctx context.Context, dir string, args []string, stdin io.Reader, out io.Writer) int {
	findings, err := check(ctx, dir, args, stdin)
	blocked := false
	for _, f := range findings {
		level := "aviso"
		if f.Block {
			level, blocked = "BLOQUEADO", true
		}
		fmt.Fprintf(out, "[docguard] %s (%s) %s: %s\n", level, f.Rule, f.Path, f.Message)
	}
	if err != nil {
		fmt.Fprintf(out, "[docguard] %v\n", err)
	}
	if err != nil || blocked {
		return 1
	}
	return 0
}

func check(ctx context.Context, dir string, args []string, _ io.Reader) ([]docguard.Finding, error) {
	if len(args) != 1 || args[0] != "pre-commit" {
		return nil, errors.New(usage)
	}
	top, err := docguard.Git{Dir: dir}.Run(ctx, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, err
	}
	return preCommit(ctx, docguard.Git{Dir: strings.TrimSuffix(string(top), "\n")})
}

func preCommit(ctx context.Context, git docguard.Git) ([]docguard.Finding, error) {
	index, err := git.Paths(ctx, "ls-files", "-z")
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(git.Dir)
	if err != nil {
		return nil, err
	}
	var disk []string
	for _, entry := range entries {
		if !entry.IsDir() {
			disk = append(disk, entry.Name())
		}
	}
	links, err := docguard.Links(index, func(name string) ([]byte, error) {
		return git.Run(ctx, "cat-file", "blob", ":0:"+name)
	})
	if err != nil {
		return nil, err
	}
	diff, err := git.Run(ctx, append([]string{"diff", "--cached"}, docguard.DiffOptions...)...)
	if err != nil {
		return nil, err
	}
	findings := append(docguard.Root(index), docguard.Loose(index, disk)...)
	return append(append(findings, links...), docguard.Secrets(diff)...), nil
}
