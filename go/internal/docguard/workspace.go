package docguard

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
)

// Boundaries enforces the Ciel layout, not a general convention for all Go or Rust projects.
func Boundaries(files []string) []Finding {
	var found []Finding
	for _, name := range files {
		var dir string
		switch path.Ext(name) {
		case ".go":
			dir = "go/"
		case ".rs":
			dir = "rust/"
		default:
			continue
		}
		if !strings.HasPrefix(name, dir) {
			found = append(found, Finding{"limite", name, "fonte fora de " + dir, true})
		}
	}
	return found
}

// Workspace checks live content. An untracked scratch directory does not become
// part of Ciel's architecture merely because it shares the working tree.
func Workspace(ctx context.Context, dir string, names, tracked []string, visible func(string) bool) ([]Finding, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	known := make(map[string]bool, len(tracked))
	for _, name := range tracked {
		known[name] = true
	}
	// Git may track targets hidden by the native walk, including .ciel guides.
	// Only use paths that still exist; never substitute a staged blob for disk content.
	for _, name := range names {
		delete(known, name)
	}
	for name := range known {
		if visible != nil && !visible(name) && !strings.HasPrefix(name, ".ciel/") {
			continue
		}
		info, err := root.Lstat(name)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if info.Mode().IsRegular() {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	findings, err := Loose(dir, names, visible)
	if err != nil {
		return nil, err
	}
	for _, name := range tracked {
		known[name] = true
	}
	var files []string
	for _, name := range names {
		top, _, nested := strings.Cut(name, "/")
		if !known[name] && ((nested && !slices.Contains(rootDirs, top)) || (!nested && !slices.Contains(rootFiles, top))) {
			if !known[top] {
				findings = append(findings, Finding{"raiz", top, "fora do Git e da estrutura do projeto", true})
				known[top] = true
			}
			continue
		}
		files = append(files, name)
	}
	findings = append(findings, Root(files)...)
	findings = append(findings, Boundaries(files)...)
	links, err := Links(files, func(docs []string) (map[string][]byte, error) {
		texts := make(map[string][]byte, len(docs))
		for _, name := range docs {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			// Excluded targets can satisfy a link, but the agent must not read them.
			if visible != nil && !visible(name) {
				continue
			}
			b, err := readRegular(root, name)
			if err != nil {
				return nil, err
			}
			texts[name] = b
		}
		return texts, nil
	})
	return append(findings, links...), err
}

// Do not follow a replaced file out of the checkout or read an unbounded document.
func readRegular(root *os.Root, name string) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s: %w", name, fs.ErrInvalid)
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, current) {
		return nil, fmt.Errorf("arquivo substituído: %s", name)
	}
	const limit = 4 << 20
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if len(b) > limit {
		return nil, fmt.Errorf("documento acima de 4 MiB: %s", name)
	}
	return b, err
}
