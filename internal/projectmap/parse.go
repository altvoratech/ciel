// Adapted from Project Map for the Ciel runtime.
package projectmap

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/tree-sitter/go-tree-sitter"
	"github.com/tree-sitter/tree-sitter-python/bindings/go"
	"github.com/tree-sitter/tree-sitter-rust/bindings/go"
	"github.com/tree-sitter/tree-sitter-typescript/bindings/go"
)

// Parser output is independent of the current inventory. Resolve it again after
// moves, aliases or generated files change, even for unchanged consumers.
type facts struct {
	Path                                     string `json:"-"`
	JS, Go, Embed, Exports, Outputs, Signals []string
	Python                                   [][2]string
	Rust                                     []string `json:",omitempty"`
	RustParsed                               bool     `json:",omitempty"`
	Build                                    []buildEdge
	Lines                                    int
}

type grammar struct {
	parser *tree_sitter.Parser
	query  *tree_sitter.Query
}
type parsers map[string]grammar

const jsQuery = `
(import_statement source: (string) @source)
(export_statement source: (string) @source)
(export_statement) @export
(call_expression function: (import) arguments: (arguments . [(string) (template_string)] @source))
(call_expression function: (identifier) @fn arguments: (arguments . [(string) (template_string)] @require)
 (#eq? @fn "require"))
(call_expression function: (member_expression
  object: (identifier) @api
  property: (property_identifier) @method)
  arguments: (arguments) @io
  (#match? @api "^(Bun|fs)$")
  (#match? @method "^(file|build|write|readFile|readFileSync|writeFile|writeFileSync)$"))
`
const pyQuery = `
(import_statement) @module
(import_from_statement) @module
(module (function_definition name: (identifier) @symbol))
(module (class_definition name: (identifier) @symbol))
`
const rustQuery = `
(source_file (mod_item !body) @rust_module)
(source_file (use_declaration argument: (_) @rust_use))
(source_file (_ (visibility_modifier) name: (_) @rust_symbol))
`

func newParsers() (parsers, error) {
	p := parsers{}
	for name, lang := range map[string]*tree_sitter.Language{
		"ts":  tree_sitter.NewLanguage(tree_sitter_typescript.LanguageTypescript()),
		"tsx": tree_sitter.NewLanguage(tree_sitter_typescript.LanguageTSX()),
		"py":  tree_sitter.NewLanguage(tree_sitter_python.Language()),
		"rs":  tree_sitter.NewLanguage(tree_sitter_rust.Language()),
	} {
		parser := tree_sitter.NewParser()
		if err := parser.SetLanguage(lang); err != nil {
			parser.Close()
			p.close()
			return nil, err
		}
		source := jsQuery
		if name == "py" {
			source = pyQuery
		} else if name == "rs" {
			source = rustQuery
		}
		query, err := tree_sitter.NewQuery(lang, source)
		if err != nil {
			parser.Close()
			p.close()
			return nil, fmt.Errorf("%s: %w", name, *err)
		}
		p[name] = grammar{parser, query}
	}
	return p, nil
}
func (p parsers) close() {
	for _, g := range p {
		g.query.Close()
		g.parser.Close()
	}
}

var frontmatter = regexp.MustCompile(`(?ms)^---[ \t]*\r?\n(.*?)^---[ \t]*\r?$`)
var astroScript = regexp.MustCompile(`(?s)<script(?:\s[^>]*)?>(.*?)</script>`)
var mdxImport = regexp.MustCompile(`(?m)^(?:import|export)[ \t]+(?:[^'"\n]*?from[ \t]*)?['"]([^'"]+)['"]`)
var fence = regexp.MustCompile("(?ms)^(?:```|~~~).*?^(?:```|~~~)[ \\t]*\\r?$")

func (p parsers) analyze(f *facts, b []byte) {
	switch path.Ext(f.Path) {
	case ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts":
		p["ts"].parse(f, b)
	case ".tsx", ".jsx":
		p["tsx"].parse(f, b)
	case ".py":
		p["py"].parse(f, b)
	case ".go":
		f.parseGo(b)
	case ".rs":
		p["rs"].parse(f, b)
	case ".astro":
		if head := frontmatter.FindSubmatch(b); head != nil {
			p["ts"].parse(f, head[1])
		}
		for _, script := range astroScript.FindAllSubmatch(b, -1) {
			p["ts"].parse(f, script[1])
		}
	case ".mdx":
		for _, m := range mdxImport.FindAllSubmatch(fence.ReplaceAll(b, nil), -1) {
			f.JS = append(f.JS, string(m[1]))
		}
	}
}

func (g grammar) parse(f *facts, b []byte) {
	tree := g.parser.Parse(b, nil)
	defer tree.Close()
	root := tree.RootNode()
	if root.HasError() {
		f.Signals = append(f.Signals, "parse parcial")
	}
	cursor := tree_sitter.NewQueryCursor()
	defer cursor.Close()
	matches := cursor.Matches(g.query, root, b)
	names := g.query.CaptureNames()
	for m := matches.Next(); m != nil; m = matches.Next() {
		for _, c := range m.Captures {
			n := &c.Node
			switch names[c.Index] {
			case "rust_module":
				f.rustModule(n, b)
			case "rust_use":
				if spec, ok := strings.CutPrefix(n.Utf8Text(b), "crate::"); ok {
					module, _, _ := strings.Cut(spec, "::")
					if !strings.ContainsAny(module, "{ \n") {
						f.Rust = append(f.Rust, "crate::"+module)
					}
				}
			case "rust_symbol":
				f.Exports = append(f.Exports, n.Utf8Text(b))
			case "io":
				f.buildCall(b, n)
			case "source", "require":
				if n.Kind() == "template_string" && strings.Contains(n.Utf8Text(b), "${") {
					continue
				}
				f.JS = append(f.JS, strings.Trim(n.Utf8Text(b), "'\"`"))
			case "export":
				if bytes.HasPrefix(b[n.StartByte():], []byte("export default")) {
					f.Exports = append(f.Exports, "default")
				}
				if decl := n.ChildByFieldName("declaration"); decl != nil {
					if name := decl.ChildByFieldName("name"); name != nil {
						f.Exports = append(f.Exports, name.Utf8Text(b))
					}
					for i := uint(0); i < decl.NamedChildCount(); i++ {
						child := decl.NamedChild(i)
						if child.Kind() == "variable_declarator" {
							if name := child.ChildByFieldName("name"); name != nil && name.Kind() == "identifier" {
								f.Exports = append(f.Exports, name.Utf8Text(b))
							}
						}
					}
				}
				if list := n.NamedChild(0); list != nil && list.Kind() == "export_clause" {
					for i := uint(0); i < list.NamedChildCount(); i++ {
						item := list.NamedChild(i)
						name := item.ChildByFieldName("alias")
						if name == nil {
							name = item.ChildByFieldName("name")
						}
						if name != nil {
							f.Exports = append(f.Exports, name.Utf8Text(b))
						}
					}
				}
			case "module":
				prefix := ""
				if mod := n.ChildByFieldName("module_name"); mod != nil {
					prefix = mod.Utf8Text(b)
				}
				cur := n.Walk()
				names := n.ChildrenByFieldName("name", cur)
				cur.Close()
				if len(names) == 0 && prefix != "" {
					f.Python = append(f.Python, [2]string{prefix, ""})
				}
				for i := range names {
					item := &names[i]
					if v := item.ChildByFieldName("name"); v != nil {
						item = v
					}
					if prefix == "" {
						f.Python = append(f.Python, [2]string{item.Utf8Text(b), ""})
					} else {
						f.Python = append(f.Python, [2]string{prefix, item.Utf8Text(b)})
					}
				}
			case "symbol":
				if s := n.Utf8Text(b); !strings.HasPrefix(s, "_") {
					f.Exports = append(f.Exports, s)
				}
			}
		}
	}
}

func (f *facts) rustModule(n *tree_sitter.Node, b []byte) {
	// Custom paths and conditional path overrides cannot be inferred from the module name.
	for prev := n.PrevNamedSibling(); prev != nil; prev = prev.PrevNamedSibling() {
		switch prev.Kind() {
		case "line_comment", "block_comment":
			continue
		case "attribute_item":
			if strings.Contains(prev.Utf8Text(b), "path") {
				f.Signals = append(f.Signals, "Rust #[path]")
				return
			}
		default:
			goto done
		}
	}
done:
	if name := n.ChildByFieldName("name"); name != nil {
		f.Rust = append(f.Rust, strings.TrimPrefix(name.Utf8Text(b), "r#"))
	}
}

func (r *resolver) rust(f *file, spec string, inputs map[string]facts) {
	dir := path.Dir(f.Path)
	module, fromRoot := strings.CutPrefix(spec, "crate::")
	if fromRoot {
		// A crate-root symbol may be an item rather than a module. Only link
		// an explicit declaration in a conventional root in this source tree.
		for path.Base(dir) != "src" && dir != "." {
			dir = path.Dir(dir)
		}
		if !slices.Contains(inputs[path.Join(dir, "lib.rs")].Rust, module) &&
			!slices.Contains(inputs[path.Join(dir, "main.rs")].Rust, module) {
			return
		}
	} else {
		switch path.Base(f.Path) {
		case "lib.rs", "main.rs", "mod.rs":
		default:
			dir = strings.TrimSuffix(f.Path, ".rs")
		}
	}
	base := path.Join(dir, module)
	r.connect(f, spec, []string{base + ".rs", path.Join(base, "mod.rs")})
}

func (r *resolver) python(f *file, mod, symbol string) {
	spec := mod
	var roots []string
	if strings.HasPrefix(mod, ".") {
		d := path.Dir(f.Path)
		for strings.HasPrefix(mod, "..") {
			d = path.Dir(d)
			mod = mod[1:]
		}
		roots = []string{d}
		mod = mod[1:]
	} else {
		roots = []string{".", "src"}
		if prefix, _, ok := strings.Cut(f.Path, "/src/"); ok {
			roots = append([]string{prefix + "/src"}, roots...)
		}
	}
	for _, root := range roots {
		base := path.Join(root, strings.ReplaceAll(mod, ".", "/"))
		for _, candidate := range []string{path.Join(base, symbol), base} {
			for _, name := range []string{candidate + ".py", path.Join(candidate, "__init__.py")} {
				if r.Files[name] != nil {
					r.connect(f, spec, []string{name})
					return
				}
			}
		}
	}
	if strings.HasPrefix(spec, ".") {
		f.Unresolved = append(f.Unresolved, spec+":"+symbol)
	} else {
		f.External = append(f.External, spec)
	}
}

func (f *facts) parseGo(b []byte) {
	doc, err := parser.ParseFile(token.NewFileSet(), f.Path, b, parser.SkipObjectResolution|parser.ParseComments)
	if err != nil {
		f.Signals = append(f.Signals, "parse parcial")
	}
	if doc == nil {
		return
	}
	for _, item := range doc.Imports {
		s, _ := strconv.Unquote(item.Path.Value)
		f.Go = append(f.Go, s)
	}
	for _, group := range doc.Comments {
		for _, c := range group.List {
			if rest, ok := strings.CutPrefix(c.Text, "//go:embed "); ok {
				for pattern := range strings.FieldsSeq(rest) {
					f.Embed = append(f.Embed, pattern)
				}
			}
		}
	}
	for _, d := range doc.Decls {
		switch v := d.(type) {
		case *ast.FuncDecl:
			if v.Name.IsExported() {
				f.Exports = append(f.Exports, v.Name.Name)
			}
		case *ast.GenDecl:
			for _, s := range v.Specs {
				if t, ok := s.(*ast.TypeSpec); ok && t.Name.IsExported() {
					f.Exports = append(f.Exports, t.Name.Name)
				}
				if values, ok := s.(*ast.ValueSpec); ok {
					for _, name := range values.Names {
						if name.IsExported() {
							f.Exports = append(f.Exports, name.Name)
						}
					}
				}
			}
		}
	}
}

func (r *resolver) goImport(f *file, s string) {
	best := ""
	for m := range r.goModules {
		if len(m) > len(best) && (s == m || strings.HasPrefix(s, m+"/")) {
			best = m
		}
	}
	if best == "" {
		f.External = append(f.External, s)
		return
	}
	r.connect(f, s, r.goFiles[path.Join(r.goModules[best], strings.TrimPrefix(s, best))])
}
