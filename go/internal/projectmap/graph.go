// Adapted from Project Map for the Ciel runtime.
package projectmap

import (
	"encoding/json"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"

	"github.com/tidwall/jsonc"
)

type project struct {
	Totals     totals                `json:"totals"`
	Files      map[string]*file      `json:"files"`
	Workspaces map[string]*workspace `json:"workspaces"`
	linked     map[string][]string   // documents by the path they link to
}

// Files, Bytes and Lines count code, configuration and documents; assets are counted apart.
type totals struct {
	Files           int   `json:"files"`
	Bytes           int64 `json:"bytes"`
	Assets          int   `json:"assets"`
	AssetBytes      int64 `json:"assetBytes"`
	Resolved        int   `json:"resolved"`
	ImportsResolved int   `json:"importsResolved"`
	ImportsMissing  int   `json:"importsMissing"`
	Lines           int   `json:"lines"`
	Unresolved      int   `json:"unresolved"`
}

type file struct {
	Path       string `json:"path"`
	digest     string
	Bytes      int64       `json:"bytes"`
	Workspace  string      `json:"workspace,omitempty"`
	Role       string      `json:"role"`
	Lines      int         `json:"lines"`
	Exports    []string    `json:"exports"`
	Imports    []string    `json:"importsInternal"`
	External   []string    `json:"importsExternal"`
	Unresolved []string    `json:"importsUnresolved"`
	UsedBy     []string    `json:"importedBy"`
	Build      []buildEdge `json:"buildEdges,omitempty"`
	Signals    []string    `json:"signals"`
	Orphan     bool        `json:"orphan,omitempty"`
}

type workspace struct {
	Name       string              `json:"name"`
	Files      int                 `json:"files"`
	Bytes      int64               `json:"bytes"`
	Deps       map[string][]string `json:"dependencies"`
	UsedBy     []string            `json:"usedBy"`
	References []string            `json:"references"`
}

func sorted(items []string) []string {
	slices.Sort(items)
	if items == nil {
		return []string{}
	}
	return slices.Compact(items)
}

func role(name string, size int64) string {
	base := path.Base(name)
	p := "/" + name
	switch {
	case asset(name, size):
		return "asset"
	case base == "package.json" || base == "go.mod" || strings.HasPrefix(base, "tsconfig") || strings.Contains(base, ".config."):
		return "config"
	case strings.Contains(p, "/test/"), strings.Contains(p, "/tests/"), strings.Contains(p, "/e2e/"),
		strings.Contains(p, "/component-tests/"), strings.Contains(p, "/test-browser/"),
		strings.Contains(base, ".test."), strings.Contains(base, ".spec."), strings.HasSuffix(base, "_test.go"), strings.HasPrefix(base, "test_"):
		return "test"
	case strings.HasPrefix(name, ".github/") || strings.Contains(p, "/script/") || strings.Contains(p, "/scripts/"):
		return "script"
	case strings.Contains(p, "/i18n/"):
		return "i18n"
	case strings.Contains(p, "/generated/") || strings.HasSuffix(name, ".d.ts"):
		return "generated"
	case strings.Contains(p, "/pages/") || base == "page.tsx" || base == "route.ts":
		return "route-page"
	case strings.Contains(p, "/agents/"):
		return "py-agent"
	case strings.Contains(p, "/routers/"):
		return "py-router"
	case strings.Contains(p, "/services/") && strings.HasSuffix(name, ".py"):
		return "py-service"
	}
	switch path.Ext(name) {
	case ".ts", ".js", ".cts", ".cjs", ".mts", ".mjs":
		return "module"
	case ".astro", ".tsx", ".jsx":
		return "component"
	case ".py":
		return "python"
	case ".go":
		return "go"
	case ".rs":
		return "rust"
	case ".md", ".mdx":
		return "docs"
	case ".css", ".scss":
		return "styles"
	case ".sql":
		return "database"
	case ".toml", ".yaml", ".yml", ".json", ".jsonc":
		return "config"
	case ".sh":
		return "script"
	default:
		return "other"
	}
}

func analyze(files map[string]*file, inputs map[string]facts, configs map[string][]byte) (*project, error) {
	p := &project{Files: files, Workspaces: map[string]*workspace{}, linked: map[string][]string{}}
	r := resolver{
		project: p, packages: map[string]manifest{}, dirs: map[string]string{}, producers: map[string]string{},
		aliases: map[string]map[string][]string{}, goModules: map[string]string{}, goFiles: map[string][]string{},
	}
	names := slices.Sorted(maps.Keys(files))
	for _, name := range names {
		f := files[name]
		dir := path.Dir(name)
		if path.Ext(name) == ".go" && !strings.HasSuffix(name, "_test.go") {
			r.goFiles[dir] = append(r.goFiles[dir], name)
		}
		base := path.Base(name)
		if f.Role == "link" || f.Bytes > parseLimit || (base != "package.json" && base != "tsconfig.json" && base != "go.mod") {
			continue
		}
		b := configs[name]
		switch base {
		case "package.json":
			var m manifest
			if err := json.Unmarshal(b, &m); err != nil {
				if name == "package.json" {
					return nil, fmt.Errorf("%s: %w", name, err)
				}
				f.Signals = append(f.Signals, "invalid manifest")
				continue
			}
			r.packages[dir] = m
		case "tsconfig.json":
			var cfg struct {
				CompilerOptions struct {
					Paths   map[string][]string
					BaseURL string
				}
			}
			if json.Unmarshal(jsonc.ToJSON(b), &cfg) != nil {
				f.Signals = append(f.Signals, "invalid configuration")
				continue
			}
			for _, targets := range cfg.CompilerOptions.Paths {
				for i, t := range targets {
					targets[i] = path.Join(dir, cfg.CompilerOptions.BaseURL, t)
				}
			}
			r.aliases[dir] = cfg.CompilerOptions.Paths
		case "go.mod":
			for line := range strings.Lines(string(b)) {
				if parts := strings.Fields(line); len(parts) >= 2 && parts[0] == "module" {
					r.goModules[strings.Trim(parts[1], `"`)] = dir
				}
			}
		}
	}
	if err := r.initWorkspaces(); err != nil {
		return nil, err
	}
	for _, name := range names {
		f := p.Files[name]
		dir := r.owner(name)
		if w := p.Workspaces[dir]; w != nil {
			f.Workspace = dir
			w.Files++
			w.Bytes += f.Bytes
		}

		data := inputs[name]
		f.Exports = slices.Clone(data.Exports)
		for _, signal := range data.Signals {
			// Cached parse facts may predate the English signal names.
			if signal == "parse parcial" {
				signal = "partial parse"
			}
			f.Signals = append(f.Signals, signal)
		}
		f.Lines = data.Lines
		before := p.Totals.Resolved
		for _, spec := range data.JS {
			r.js(f, spec)
		}
		for _, spec := range data.Python {
			r.python(f, spec[0], spec[1])
		}
		for _, spec := range data.Go {
			r.goImport(f, spec)
		}
		for _, spec := range data.Rust {
			r.rust(f, spec, inputs)
		}
		// Count literal imports before embed/build heuristics and deduplication.
		p.Totals.ImportsResolved += p.Totals.Resolved - before
		p.Totals.ImportsMissing += len(f.Unresolved)
		for _, pattern := range data.Embed {
			var hits []string
			for _, target := range names {
				if ok, _ := path.Match(path.Join(path.Dir(name), strings.Trim(pattern, "\"`")), target); ok {
					hits = append(hits, target)
				}
			}
			r.connect(f, pattern, hits)
		}
		for _, edge := range data.Build {
			r.buildLink(f, edge)
		}
		for _, output := range data.Outputs {
			if prev, ok := r.producers[output]; ok && prev != name {
				r.producers[output] = ""
			} else {
				r.producers[output] = name
			}
		}
	}
	r.linkGenerated()
	for _, name := range names {
		cite(p.linked, name, inputs[name].Docs)
	}
	for _, f := range p.Files {
		f.UsedBy = sorted(f.UsedBy)
		f.Imports = sorted(f.Imports)
		f.External = sorted(f.External)
		f.Unresolved = sorted(f.Unresolved)
		f.Exports = sorted(f.Exports)
		f.Signals = sorted(f.Signals)
		f.Orphan = len(f.UsedBy) == 0 && (f.Role == "module" || f.Role == "component" || f.Role == "python") && !slices.Contains(f.Signals, "entry point") && !strings.HasPrefix(path.Base(f.Path), "__")
		if f.Role == "asset" {
			p.Totals.Assets++
			p.Totals.AssetBytes += f.Bytes
		} else {
			p.Totals.Files++
			p.Totals.Bytes += f.Bytes
			p.Totals.Lines += f.Lines
		}
		p.Totals.Unresolved += len(f.Unresolved)
	}
	for dir, w := range p.Workspaces {
		manifest := p.Files[path.Join(dir, "package.json")]
		for target, kinds := range w.Deps {
			w.Deps[target] = sorted(kinds)
			manifest.Signals = append(manifest.Signals, target+" ("+strings.Join(w.Deps[target], ", ")+")")
			other := p.Workspaces[target]
			other.UsedBy = append(other.UsedBy, dir)
		}
		manifest.Signals = sorted(manifest.Signals)
		w.References = sorted(w.References)
	}
	for _, w := range p.Workspaces {
		w.UsedBy = sorted(w.UsedBy)
	}
	return p, nil
}
