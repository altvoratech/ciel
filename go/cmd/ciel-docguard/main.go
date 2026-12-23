// Local workspace diagnostics and the Git-only guard used by hooks and CI.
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

	"github.com/altvoratech/ciel/internal/docguard"
	"github.com/altvoratech/ciel/internal/projectmap"
)

const usage = "uso: ciel-docguard workspace | pre-commit | commit-msg <arquivo> | pre-push < refs | range <base>..<commit>"

// source marks the commits that already have the guard. Earlier ones did not have to follow its rules.
const source = "go/cmd/ciel-docguard/main.go"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	os.Exit(run(ctx, ".", os.Args[1:], os.Stdin, os.Stderr))
}

// run returns the exit status. Any failure to check blocks the operation.
func run(ctx context.Context, dir string, args []string, stdin io.Reader, out io.Writer) int {
	findings, err := check(ctx, dir, args, stdin)
	if len(args) > 0 && (err != nil || len(findings) > 0) {
		fmt.Fprintf(out, "[docguard] modo: %s\n", args[0])
	}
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
		fmt.Fprintln(out, "[docguard] THE BLOCK WILL BE LIFTED ONCE ALL OUTSTANDING ISSUES ARE RESOLVED. DO NOT ATTEMPT TO BYPASS THE BLOCK.")
		return 1
	}
	return 0
}

func check(ctx context.Context, dir string, args []string, stdin io.Reader) ([]docguard.Finding, error) {
	command := strings.Join(args[:min(1, len(args))], "")
	if want := map[string]int{"workspace": 1, "pre-commit": 1, "commit-msg": 2, "pre-push": 1, "range": 2}[command]; want == 0 || len(args) != want {
		return nil, errors.New(usage)
	}
	top, err := docguard.Git{Dir: dir}.Run(ctx, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, err
	}
	git := docguard.Git{Dir: strings.TrimSuffix(string(top), "\n")}
	switch command {
	case "workspace":
		return workspace(ctx, git)
	case "pre-commit":
		return preCommit(ctx, git)
	case "commit-msg":
		return commitMsg(ctx, git, inside(dir, args[1]))
	case "pre-push":
		return prePush(ctx, git, stdin)
	}
	_, tip, ok := strings.Cut(args[1], "..")
	if !ok || tip == "" || strings.HasPrefix(tip, ".") {
		return nil, errors.New(usage)
	}
	return commits(ctx, git, tip, args[1])
}

func workspace(ctx context.Context, git docguard.Git) ([]docguard.Finding, error) {
	tracked, err := (docguard.Tree{Git: git}).Files(ctx)
	if err != nil {
		return nil, err
	}
	names, err := projectmap.ListOnce(ctx, filepath.Join(git.Dir, "bin"), git.Dir)
	if err != nil {
		return nil, err
	}
	return docguard.Workspace(ctx, git.Dir, names, tracked, nil)
}

// inside resolves a path that Git gives relative to the folder it ran in.
func inside(dir, name string) string {
	if filepath.IsAbs(name) {
		return name
	}
	return filepath.Join(dir, name)
}

func preCommit(ctx context.Context, git docguard.Git) ([]docguard.Finding, error) {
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
	index := docguard.Tree{Git: git}
	files, err := index.Files(ctx)
	if err != nil {
		return nil, err
	}
	findings, err := tree(ctx, index, files)
	if err != nil {
		return nil, err
	}
	diff, err := git.Run(ctx, append([]string{"diff", "--cached"}, docguard.DiffOptions...)...)
	if err != nil {
		return nil, err
	}
	return append(append(findings, docguard.Loose(files, disk)...), docguard.Secrets(diff)...), nil
}

// tree applies the rules about the whole content of one tree.
func tree(ctx context.Context, t docguard.Tree, files []string) ([]docguard.Finding, error) {
	links, err := docguard.Links(files, func(names []string) (map[string][]byte, error) { return t.Read(ctx, names) })
	findings := append(docguard.Root(files), docguard.Boundaries(files)...)
	return append(findings, links...), err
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
	index := docguard.Tree{Git: git}
	files, err := index.Files(ctx)
	if err != nil {
		return nil, err
	}
	return coverage(ctx, index, files, changed, string(message))
}

// coverage asks the project map which documents of the same tree describe the changed code.
func coverage(ctx context.Context, t docguard.Tree, files, changed []string, message string) ([]docguard.Finding, error) {
	code := docguard.Code(changed)
	if len(code) == 0 {
		return nil, nil
	}
	docs, err := t.Read(ctx, slices.DeleteFunc(slices.Clone(files), func(name string) bool {
		return filepath.Ext(name) != ".md" || !docguard.Living(name)
	}))
	if err != nil {
		return nil, err
	}
	return docguard.Coverage(changed, projectmap.Cover(files, docs, code), message), nil
}

// prePush reads "<local ref> <local id> <remote ref> <remote id>" lines, where zeros mean that the ref does not exist.
func prePush(ctx context.Context, git docguard.Git, stdin io.Reader) ([]docguard.Finding, error) {
	refs, err := io.ReadAll(stdin)
	if err != nil {
		return nil, err
	}
	var findings []docguard.Finding
	for line := range strings.Lines(string(refs)) {
		fields := strings.Fields(line)
		if len(fields) != 4 {
			return nil, fmt.Errorf("pre-push: linha inesperada do Git: %q", line)
		}
		local, remote := fields[1], fields[3]
		if strings.Trim(local, "0") == "" {
			continue
		}
		revs := []string{local, "--not", "--remotes"}
		// The remote id is unknown here when nobody fetched it; Git then refuses the push unless it is forced.
		if _, err := git.Run(ctx, "cat-file", "-e", remote+"^{commit}"); err == nil {
			revs = append(revs, remote)
		}
		found, err := commits(ctx, git, local, revs...)
		if err != nil {
			return nil, err
		}
		findings = append(findings, found...)
	}
	return findings, nil
}

// commits checks each commit of a range, because a secret removed later is still published, and then the last tree.
func commits(ctx context.Context, git docguard.Git, tip string, revs ...string) ([]docguard.Finding, error) {
	list, err := git.Run(ctx, append([]string{"rev-list", "--reverse", "--no-merges"}, revs...)...)
	if err != nil {
		return nil, err
	}
	var findings []docguard.Finding
	for _, id := range strings.Fields(string(list)) {
		found, err := commit(ctx, docguard.Tree{Git: git, Rev: id})
		if err != nil {
			return nil, err
		}
		for _, f := range found {
			f.Message += " (commit " + id[:10] + ")"
			findings = append(findings, f)
		}
	}
	last := docguard.Tree{Git: git, Rev: tip}
	files, err := last.Files(ctx)
	if err != nil || !slices.Contains(files, source) {
		return findings, err
	}
	found, err := tree(ctx, last, files)
	return append(findings, found...), err
}

func commit(ctx context.Context, t docguard.Tree) ([]docguard.Finding, error) {
	show := []string{"diff-tree", "--root", "--no-commit-id", "-r"}
	diff, err := t.Run(ctx, append(append(slices.Clone(show), docguard.DiffOptions...), "-p", t.Rev)...)
	if err != nil {
		return nil, err
	}
	findings := docguard.Secrets(diff)
	files, err := t.Files(ctx)
	if err != nil || !slices.Contains(files, source) {
		return findings, err
	}
	changed, err := t.Paths(ctx, append(slices.Clone(show), "--name-only", "--no-renames", "-z", t.Rev)...)
	if err != nil {
		return nil, err
	}
	message, err := t.Run(ctx, "log", "-1", "--no-show-signature", "--format=%B", t.Rev)
	if err != nil {
		return nil, err
	}
	found, err := coverage(ctx, t, files, changed, string(message))
	return append(findings, found...), err
}
