// Adapted from Project Map for the Ciel runtime.
package projectmap

import (
	"encoding/json"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"
)

type manifest struct {
	Name                 string
	Workspaces           json.RawMessage
	Exports              any
	Imports              map[string]any
	Main, Module, Types  string
	Dependencies         map[string]string
	DevDependencies      map[string]string
	PeerDependencies     map[string]string
	OptionalDependencies map[string]string
}

type resolver struct {
	*project
	packages  map[string]manifest
	dirs      map[string]string
	aliases   map[string]map[string][]string
	goModules map[string]string
	goFiles   map[string][]string
	producers map[string]string
}

func (r *resolver) initWorkspaces() error {
	var patterns []string
	root := r.packages["."]
	if len(root.Workspaces) > 0 && json.Unmarshal(root.Workspaces, &patterns) != nil {
		var ws struct{ Packages []string }
		if err := json.Unmarshal(root.Workspaces, &ws); err != nil {
			return err
		}
		patterns = ws.Packages
	}
	for _, dir := range slices.Sorted(maps.Keys(r.packages)) {
		m := r.packages[dir]
		// A Python/Go repository can contain standalone JS apps without a
		// workspace manifest at its root (e.g. Editorial Manager).
		include := len(patterns) == 0 && (dir == "." || root.Name == "")
		for _, pattern := range patterns {
			pattern = strings.TrimPrefix(pattern, "./")
			if ok, _ := path.Match(pattern, dir); ok {
				include = true
			}
			if strings.HasSuffix(pattern, "/**") && strings.HasPrefix(dir, strings.TrimSuffix(pattern, "**")) {
				include = true
			}
		}
		if !include || m.Name == "" {
			continue
		}
		if prev, ok := r.dirs[m.Name]; ok {
			return fmt.Errorf("duplicate package %s in %s and %s", m.Name, prev, dir)
		}
		r.dirs[m.Name] = dir
		r.Workspaces[dir] = &workspace{Name: m.Name, Deps: map[string][]string{}}
	}
	for dir, w := range r.Workspaces {
		m := r.packages[dir]
		for kind, deps := range map[string]map[string]string{
			"runtime": m.Dependencies, "dev": m.DevDependencies,
			"peer": m.PeerDependencies, "optional": m.OptionalDependencies,
		} {
			for name := range deps {
				if target, ok := r.dirs[name]; ok && target != dir {
					w.Deps[target] = append(w.Deps[target], kind)
				}
			}
		}
		// Public entry points may have no consumer inside this checkout.
		for _, target := range append(targets(m.Exports), m.Main, m.Module, m.Types, "index") {
			if target == "" {
				continue
			}
			pattern := path.Join(dir, cleanSpec(target))
			if strings.Contains(pattern, "*") {
				for name, f := range r.Files {
					if _, ok := match(pattern, name); ok {
						f.Signals = append(f.Signals, "entry point")
					}
				}
			} else if f := r.Files[r.lookup(pattern)]; f != nil {
				f.Signals = append(f.Signals, "entry point")
			}
		}
	}
	return nil
}

func (r *resolver) owner(name string) string {
	for dir := path.Dir(name); ; dir = path.Dir(dir) {
		if r.Workspaces[dir] != nil {
			return dir
		}
		if dir == "." || dir == "/" {
			return ""
		}
	}
}

// Keep the union of the conditional branches: e.g. a browser, Bun and
// TypeScript can all use different files for the same package import.
func targets(value any) []string {
	var result []string
	switch v := value.(type) {
	case string:
		return []string{v}
	case []any:
		for _, item := range v {
			result = append(result, targets(item)...)
		}
	case map[string]any:
		for _, item := range v {
			result = append(result, targets(item)...)
		}
	}
	return sorted(result)
}

func match(pattern, s string) (string, bool) {
	before, after, star := strings.Cut(pattern, "*")
	if !star {
		return "", pattern == s
	}
	if len(s) < len(before)+len(after) || !strings.HasPrefix(s, before) || !strings.HasSuffix(s, after) {
		return "", false
	}
	return s[len(before) : len(s)-len(after)], true
}

func mapping[T any](table map[string]T, s string) (T, string, bool) {
	if v, ok := table[s]; ok {
		return v, "", true
	}
	var best, sub string
	for key := range table {
		if part, ok := match(key, s); ok && (len(key) > len(best) || len(key) == len(best) && key < best) {
			best, sub = key, part
		}
	}
	return table[best], sub, best != ""
}

func cleanSpec(s string) string {
	name, _, _ := strings.Cut(s, "?")
	return name
}

func (r *resolver) lookup(name string) string {
	if r.Files[name] != nil {
		return name
	}
	ext := path.Ext(name)
	// NodeNext source imports name the emitted JavaScript.
	for _, replacement := range map[string][]string{".js": {".ts", ".tsx", ".d.ts"}, ".jsx": {".tsx"}, ".mjs": {".mts"}, ".cjs": {".cts"}}[ext] {
		if p := strings.TrimSuffix(name, ext) + replacement; r.Files[p] != nil {
			return p
		}
	}
	for _, base := range []string{name, path.Join(name, "index")} {
		for _, suffix := range []string{".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs", ".json", ".d.ts", ".astro"} {
			if r.Files[base+suffix] != nil {
				return base + suffix
			}
		}
	}
	return ""
}

func (r *resolver) connect(f *file, spec string, paths []string) {
	kind := "import"
	if f.Role == "test" || f.Role == "script" {
		kind = f.Role
	}
	r.connectAs(f, spec, paths, kind)
}

func (r *resolver) connectAs(f *file, spec string, paths []string, kind string) {
	found := false
	for _, name := range paths {
		target := r.Files[name]
		if target == nil {
			continue
		}
		found = true
		if f.Path == name {
			continue
		}
		f.Imports = append(f.Imports, name)
		target.UsedBy = append(target.UsedBy, f.Path)
		dest := r.owner(name)
		if dest != "" && dest != f.Workspace {
			if w := r.Workspaces[f.Workspace]; w != nil {
				w.Deps[dest] = append(w.Deps[dest], kind)
			} else {
				r.Workspaces[dest].References = append(r.Workspaces[dest].References, f.Path)
			}
		}
	}
	if found {
		r.Totals.Resolved++
	} else {
		f.Unresolved = append(f.Unresolved, spec)
	}
}

func (r *resolver) js(f *file, spec string) {
	s := cleanSpec(spec)
	dir := path.Dir(f.Path)
	if strings.HasPrefix(s, ".") {
		r.connect(f, spec, []string{r.lookup(path.Join(dir, s))})
		return
	}
	for d := dir; ; d = path.Dir(d) {
		if aliases, ok := r.aliases[d]; ok {
			if list, sub, ok := mapping(aliases, s); ok {
				for _, t := range list {
					if name := r.lookup(strings.ReplaceAll(t, "*", sub)); name != "" {
						r.connect(f, spec, []string{name})
						return
					}
				}
				f.Unresolved = append(f.Unresolved, spec)
				return
			}
			break
		}
		if d == "." {
			break
		}
	}
	var value any
	var sub string
	base := f.Workspace
	if strings.HasPrefix(s, "#") {
		if base == "" {
			base = "."
		}
		value, sub, _ = mapping(r.packages[base].Imports, s)
	} else {
		name, rest, _ := strings.Cut(s, "/")
		if strings.HasPrefix(name, "@") {
			part, tail, _ := strings.Cut(rest, "/")
			name += "/" + part
			rest = tail
		}
		base = r.dirs[name]
		if base == "" {
			f.External = append(f.External, spec)
			return
		}
		m := r.packages[base]
		key := "."
		if rest != "" {
			key = "./" + rest
		}
		switch table := m.Exports.(type) {
		case nil:
			if rest != "" {
				value = key
			} else {
				value = []any{m.Types, m.Module, m.Main, "index"}
			}
		case map[string]any:
			if key == "." && !slices.ContainsFunc(slices.Collect(maps.Keys(table)), func(k string) bool { return strings.HasPrefix(k, ".") }) {
				value = table
			} else {
				value, sub, _ = mapping(table, key)
			}
		default:
			if key == "." {
				value = table
			}
		}
	}
	var paths []string
	for _, t := range targets(value) {
		if t == "" {
			continue
		}
		name := r.lookup(path.Join(base, strings.ReplaceAll(cleanSpec(t), "*", sub)))
		if name != "" {
			paths = append(paths, name)
		}
	}
	r.connect(f, spec, sorted(paths))
}
