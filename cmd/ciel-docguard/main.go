// Documentation guard for Git hooks and CI. It reads what Git will record, not the shared working tree.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/docguard"
	"github.com/altvoratech/ciel/internal/projectmap"
)

const usage = "uso: ciel-docguard pre-commit | commit-msg <arquivo>"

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
	command := strings.Join(args[:min(1, len(args))], "")
	if want := map[string]int{"pre-commit": 1, "commit-msg": 2}[command]; want == 0 || len(args) != want {
		return nil, errors.New(usage)
	}
	top, err := docguard.Git{Dir: dir}.Run(ctx, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, err
	}
	git := docguard.Git{Dir: strings.TrimSuffix(string(top), "\n")}
	if command == "pre-commit" {
		return preCommit(ctx, git)
	}
	return commitMsg(ctx, git, inside(dir, args[1]))
}

// inside resolves a path that Git gives relative to the folder it ran in.
func inside(dir, name string) string {
	if filepath.IsAbs(name) {
		return name
	}
	return filepath.Join(dir, name)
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

func commitMsg(ctx context.Context, git docguard.Git, file string) ([]docguard.Finding, error) {
	message, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	// A merge joins commits that were already checked.
	head, err := git.Run(ctx, "rev-parse", "--git-path", "MERGE_HEAD")
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(inside(git.Dir, strings.TrimSuffix(string(head), "\n"))); err == nil {
		return nil, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	changed, err := git.Paths(ctx, "diff", "--cached", "--name-only", "--no-renames", "-z")
	if err != nil {
		return nil, err
	}
	return coverage(ctx, git, changed, string(message))
}

// coverage asks the project map which documents describe the changed code.
func coverage(ctx context.Context, git docguard.Git, changed []string, message string) ([]docguard.Finding, error) {
	code := docguard.Code(changed)
	if len(code) == 0 {
		return nil, nil
	}
	// A private profile: the guard must not add scans to the history of ciel_map.
	profile := filepath.Join(git.Dir, ".artifacts", "docguard")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		return nil, err
	}
	index, err := projectmap.Open(ctx, config.Project{CWD: git.Dir, Profile: profile}, func(ctx context.Context) ([]string, uint64, error) {
		names, err := git.Paths(ctx, "ls-files", "-z")
		// Another session may have removed a versioned file from disk.
		names = slices.DeleteFunc(names, func(name string) bool {
			_, err := os.Lstat(filepath.Join(git.Dir, name))
			return errors.Is(err, fs.ErrNotExist)
		})
		return names, 0, err
	})
	if err != nil {
		return nil, err
	}
	defer index.Close()
	cover, err := index.Docs(ctx, code, docguard.Living)
	if err != nil {
		return nil, err
	}
	return docguard.Coverage(changed, cover, message), nil
}
