package projectmap

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"

	"github.com/altvoratech/ciel/internal/storage"
)

type Query struct {
	Action string `json:"action"`
	Path   string `json:"path"`
	To     string `json:"to"`
	Query  string `json:"query"`
	All    bool   `json:"all"`
	Limit  int    `json:"limit"`
	Offset int    `json:"offset"`
}

type response struct {
	Totals *totals           `json:"totals,omitempty"`
	Items  []json.RawMessage `json:"items"`
	Count  int               `json:"count"`
	Next   int               `json:"nextOffset,omitempty"`
}

// Report applies the same response bounds to graph queries and local workspace checks.
func Report(q Query, collect func(func(any)) error) ([]byte, error) {
	return page(q, nil, collect)
}

func page(q Query, p *project, collect func(func(any)) error) ([]byte, error) {
	if q.Limit == 0 {
		q.Limit = 30
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 {
		return nil, errors.New("expected limit 1..100 and nonnegative offset")
	}
	res := response{Items: []json.RawMessage{}}
	if p != nil && (q.Action == "overview" || q.Action == "inspect") {
		res.Totals = &p.Totals
	}
	size := 0
	add := func(item any) {
		res.Count++
		if res.Count <= q.Offset || res.Next != 0 {
			return
		}
		raw, _ := json.Marshal(item)
		if len(raw) > 24000 {
			raw = json.RawMessage(`{"omitted":"oversized item"}`)
		}
		if len(res.Items) >= q.Limit || size+len(raw) > 24000 {
			res.Next = res.Count - 1
			return
		}
		res.Items = append(res.Items, raw)
		size += len(raw)
	}
	if err := collect(add); err != nil {
		return nil, err
	}
	return json.Marshal(res)
}

// Run refreshes the index and reads the history in the same transaction.
// A missing target still commits a successful scan (it may have been deleted).
func (i *Index) Run(ctx context.Context, q Query) ([]byte, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	tx, err := i.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	p, err := i.refresh(ctx, tx)
	if err != nil {
		return nil, err
	}
	result, queryErr := p.answer(ctx, tx, q)
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	// Space left by replaced and deleted facts; the answer does not depend on it.
	_ = storage.Compact(ctx, i.db)
	return result, queryErr
}

func (p *project) answer(ctx context.Context, tx *sql.Tx, q Query) ([]byte, error) {
	return page(q, p, func(add func(any)) error {
		return p.collect(ctx, tx, q, add)
	})
}

func (p *project) collect(ctx context.Context, tx *sql.Tx, q Query, add func(any)) error {
	name := path.Clean(q.Path)
	term := strings.ToLower(q.Query)
	switch q.Action {
	case "overview":
		// A workspace is the useful unit in a monorepo; other files group by top-level directory.
		type group struct {
			Path   string `json:"path"`
			Files  int    `json:"files"`
			Lines  int    `json:"lines"`
			Assets int    `json:"assets,omitempty"`
		}
		groups := map[string]*group{}
		for name, f := range p.Files {
			key := f.Workspace
			if key == "" || key == "." {
				if dir, _, ok := strings.Cut(name, "/"); ok {
					key = dir
				} else {
					key = "."
				}
			}
			g := groups[key]
			if g == nil {
				g = &group{Path: key}
				groups[key] = g
			}
			if f.Role == "asset" {
				g.Assets++
			} else {
				g.Files++
				g.Lines += f.Lines
			}
		}
		for _, key := range slices.Sorted(maps.Keys(groups)) {
			add(groups[key])
		}
	case "files", "symbols", "orphans":
		for _, file := range slices.Sorted(maps.Keys(p.Files)) {
			if name != "." && file != name && !strings.HasPrefix(file, name+"/") {
				continue
			}
			f := p.Files[file]
			if q.Action == "symbols" {
				for _, symbol := range f.Exports {
					if strings.Contains(strings.ToLower(symbol), term) {
						add(map[string]string{"path": file, "symbol": symbol})
					}
				}
			} else if (q.Action != "orphans" || f.Orphan) && strings.Contains(strings.ToLower(file), term) {
				add(file)
			}
		}
	case "broken-imports", "coverage", "duplicates", "cycles", "hotspots":
		return p.diagnostics(ctx, q, add)
	case "history", "diff":
		rows, err := tx.QueryContext(ctx, "SELECT id,stamp,digest,changes FROM visits ORDER BY id DESC")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int
			var stamp, digest string
			var raw []byte
			if err := rows.Scan(&id, &stamp, &digest, &raw); err != nil {
				return err
			}
			v, err := readVisit(raw)
			if err != nil {
				return err
			}
			total := v.Added + v.Modified + v.Deleted
			if q.Action == "diff" {
				for _, c := range v.Paths {
					add(c)
				}
				if v.Truncated {
					add(map[string]int{"omitted": total - len(v.Paths)})
				}
				break
			}
			add(map[string]any{"id": id, "utc": stamp, "digest": digest, "changes": total,
				"added": v.Added, "modified": v.Modified, "deleted": v.Deleted})
		}
		if err := rows.Err(); err != nil {
			return err
		}
	case "docs":
		if q.Path == "" {
			return errors.New("path required")
		}
		coverage := p.coverage(name)
		for _, doc := range coverage.Docs {
			add(map[string]string{"path": doc, "via": coverage.Via})
		}
	case "inspect", "deps", "impact", "trace":
		if q.Path == "" {
			return errors.New("path required")
		}
		f := p.Files[name]
		if f == nil {
			for dir, w := range p.Workspaces {
				if w.Name == q.Path {
					name = dir
					break
				}
			}
		}
		if f == nil && p.Workspaces[name] == nil {
			return errors.New("unknown file or workspace; use files with a relative path")
		}
		switch q.Action {
		case "inspect":
			if f == nil {
				w := p.Workspaces[name]
				add(map[string]any{"workspace": w.Name, "path": name, "files": w.Files, "bytes": w.Bytes})
				for _, dep := range slices.Sorted(maps.Keys(w.Deps)) {
					add(map[string][]string{dep: w.Deps[dep]})
				}
				for _, src := range w.UsedBy {
					add(map[string]string{"usedBy": src})
				}
				break
			}
			add(map[string]any{"path": name, "lines": f.Lines, "role": f.Role, "workspace": f.Workspace, "signals": f.Signals})
			for _, group := range []struct {
				key   string
				items []string
			}{{"export", f.Exports}, {"dependency", f.Imports}, {"usedBy", f.UsedBy}, {"unresolved", f.Unresolved}, {"external", f.External}, {"documentedBy", p.linked[name]}} {
				for _, item := range group.items {
					add(map[string]string{group.key: item})
				}
			}
			for _, edge := range f.Build {
				add(edge)
			}
		case "trace":
			to := path.Clean(q.To)
			if f == nil || p.Files[to] == nil {
				return errors.New("trace requires two file paths: path and to")
			}
			for _, step := range p.walk(name, to, false, true) {
				add(step)
			}
		default:
			for _, step := range p.walk(name, "", q.Action == "impact", q.All) {
				add(step)
			}
		}
	default:
		return fmt.Errorf("unknown map action %q", q.Action)
	}
	return nil
}

// Breadth-first traversal gives a shortest trace and handles import cycles.
func (p *project) walk(start, to string, reverse, all bool) []string {
	queue := []string{start}
	prev := map[string]string{start: ""}
	for head := 0; head < len(queue); head++ {
		n := queue[head]
		if n == to {
			var result []string
			for ; n != ""; n = prev[n] {
				result = append(result, n)
			}
			slices.Reverse(result)
			return result
		}
		var next []string
		if f := p.Files[n]; f != nil {
			next = f.Imports
			if reverse {
				next = f.UsedBy
			}
		} else {
			w := p.Workspaces[n]
			next = w.UsedBy
			if !reverse {
				next = slices.Sorted(maps.Keys(w.Deps))
			}
		}
		for _, target := range next {
			if _, ok := prev[target]; !ok {
				prev[target] = n
				queue = append(queue, target)
			}
		}
		if !all {
			break
		}
	}
	if to != "" {
		return nil
	}
	return queue[1:]
}
