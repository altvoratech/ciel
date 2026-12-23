package projectmap

import (
	"context"
	"maps"
	"path"
	"slices"
	"strings"
)

func (p *project) diagnostics(ctx context.Context, q Query, add func(any)) error {
	names := slices.Sorted(maps.Keys(p.Files))
	prefix := path.Clean(q.Path)
	term := strings.ToLower(q.Query)
	matches := func(name string) bool {
		return (prefix == "." || name == prefix || strings.HasPrefix(name, prefix+"/")) && strings.Contains(strings.ToLower(name), term)
	}
	if q.Action == "cycles" {
		return p.cycles(ctx, names, matches, add)
	}
	first := map[string]string{}
	var large []*file
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return err
		}
		f := p.Files[name]
		if !matches(name) {
			continue
		}
		if q.Action == "broken-imports" {
			for _, target := range f.Unresolved {
				add(map[string]string{"path": name, "unresolved": target})
			}
			continue
		}
		switch path.Ext(name) {
		case ".go", ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cts", ".cjs", ".py", ".astro":
		default:
			continue
		}
		switch q.Action {
		case "coverage":
			if p.coverage(name).Via == "none" {
				add(name)
			}
		case "duplicates":
			// Asset and large-file stamps are not hashes of content.
			if f.Bytes == 0 || len(f.digest) != 64 {
				continue
			}
			if original := first[f.digest]; original != "" {
				add(map[string]string{"path": name, "sameAs": original})
			} else {
				first[f.digest] = name
			}
		case "hotspots":
			if f.Lines >= 800 {
				large = append(large, f)
			}
		}
	}
	slices.SortStableFunc(large, func(a, b *file) int { return b.Lines - a.Lines })
	for _, f := range large {
		add(map[string]any{"path": f.Path, "lines": f.Lines, "consumers": len(f.UsedBy)})
	}
	return nil
}

// Kosaraju's two passes use the forward and reverse edges already held by the map.
func (p *project) cycles(ctx context.Context, names []string, matches func(string) bool, add func(any)) error {
	seen := map[string]bool{}
	var order, group []string
	var visit func(string, bool)
	visit = func(name string, reverse bool) {
		if seen[name] || ctx.Err() != nil {
			return
		}
		seen[name] = true
		f := p.Files[name]
		edges := f.Imports
		if reverse {
			edges = f.UsedBy
			group = append(group, name)
		}
		for _, next := range edges {
			visit(next, reverse)
		}
		if !reverse {
			order = append(order, name)
		}
	}
	for _, name := range names {
		visit(name, false)
	}
	clear(seen)
	for _, name := range slices.Backward(order) {
		if err := ctx.Err(); err != nil {
			return err
		}
		if seen[name] {
			continue
		}
		group = nil
		visit(name, true)
		if len(group) > 1 && slices.ContainsFunc(group, matches) {
			slices.Sort(group)
			add(map[string]any{"members": group})
		}
	}
	return ctx.Err()
}
