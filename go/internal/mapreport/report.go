// Package mapreport combines map queries with read-only workspace diagnostics.
package mapreport

import (
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/docguard"
	"github.com/altvoratech/ciel/internal/projectmap"
)

func Run(ctx context.Context, index *projectmap.Index, q projectmap.Query) ([]byte, error) {
	switch q.Action {
	case "validate", "boundaries", "broken-links", "changes", "migration":
	default:
		return index.Run(ctx, q)
	}
	return projectmap.Report(q, func(add func(any)) error {
		names, err := index.Names(ctx)
		if err != nil {
			return err
		}
		dir := index.Directory()
		allowed := index.Allowed
		if q.Action != "changes" && q.Action != "migration" {
			allowed = func(name string) bool { return index.Allowed(name) || strings.HasPrefix(name, ".ciel/") }
		}
		tracked, err := staged(ctx, dir, allowed)
		if err != nil {
			return err
		}
		if q.Action == "changes" || q.Action == "migration" {
			return changes(ctx, dir, names, tracked, index.Allowed, func(c change) {
				if q.Action == "migration" && c.Kind != "moved" {
					return
				}
				if q.Path == "" || c.Path == q.Path || strings.HasPrefix(c.Path, q.Path+"/") || c.From == q.Path || strings.HasPrefix(c.From, q.Path+"/") {
					add(c)
				}
			})
		}
		findings, err := docguard.Workspace(ctx, dir, names, slices.Collect(maps.Keys(tracked)), index.Allowed)
		if err != nil {
			return err
		}
		for _, f := range findings {
			if q.Action == "validate" || q.Action == "boundaries" && f.Rule == "limite" || q.Action == "broken-links" && f.Rule == "links" {
				add(map[string]any{"path": f.Path, "kind": f.Rule, "message": f.Message, "block": f.Block})
			}
		}
		return nil
	})
}
