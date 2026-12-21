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
	RustParser                               int      `json:",omitempty"`
	Docs                                     []string `json:",omitempty"`
	DocParser                                int      `json:",omitempty"`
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

// Bump rustParser when Rust facts change meaning, so cached files are parsed again.
const rustParser = 3

const rustQuery = `
(mod_item !body) @rust_module
(use_declaration argument: (_) @rust_use)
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
	case ".md":
		f.Docs = MarkdownLinks(b)
	case ".mdx":
		f.Docs = MarkdownLinks(b)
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
		f.Signals = append(f.Signals, "partial parse")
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
				f.Rust = append(f.Rust, rustUsesAt(n.Utf8Text(b), rustInlineModDepth(n))...)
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

var rustPathAttr = regexp.MustCompile(`\bpath\s*=`)

// rustModule records `mod a;` as "a" and `mod outer { mod a; }` as "outer/a", relative to the file's module.
func (f *facts) rustModule(n *tree_sitter.Node, b []byte) {
	var names []string
	for item := n; item != nil; {
		// Custom paths and conditional path overrides cannot be inferred from the module name.
		if rustCustomPath(item, b) {
			f.Signals = append(f.Signals, "Rust #[path]")
			return
		}
		name := item.ChildByFieldName("name")
		if name == nil {
			return
		}
		names = append([]string{strings.TrimPrefix(name.Utf8Text(b), "r#")}, names...)
		parent := item.Parent()
		if parent != nil && parent.Kind() == "source_file" {
			break
		}
		// Modules declared inside functions or other items resolve differently; leave them out.
		if parent == nil || parent.Kind() != "declaration_list" || parent.Parent() == nil || parent.Parent().Kind() != "mod_item" {
			return
		}
		item = parent.Parent()
	}
	f.Rust = append(f.Rust, strings.Join(names, "/"))
}

func rustCustomPath(n *tree_sitter.Node, b []byte) bool {
	for prev := n.PrevNamedSibling(); prev != nil; prev = prev.PrevNamedSibling() {
		switch prev.Kind() {
		case "line_comment", "block_comment":
			continue
		case "attribute_item":
			if rustPathAttr.MatchString(prev.Utf8Text(b)) {
				return true
			}
		default:
			return false
		}
	}
	return false
}

func rustInlineModDepth(n *tree_sitter.Node) int {
	depth := 0
	for p := n.Parent(); p != nil; p = p.Parent() {
		if p.Kind() == "mod_item" {
			depth++
		}
	}
	return depth
}

// rustUses returns the first module of each `crate::` or `super::` path of a use declaration:
// `crate::a::{b, c}` gives "crate::a"; `crate::{a, b::c}` gives "crate::a" and "crate::b";
// `super::super::a` gives "super::super::a". Paths from other crates and `self::` (already
// linked by the `mod` declaration) give nothing.
func rustUses(text string) []string {
	return rustUsesAt(text, 0)
}

func rustUsesAt(text string, inlineMods int) []string {
	text = strings.Join(strings.Fields(text), " ")
	if group, ok := strings.CutPrefix(text, "{"); ok && strings.HasSuffix(group, "}") {
		var specs []string
		for _, item := range splitRustGroup(strings.TrimSuffix(group, "}")) {
			specs = append(specs, rustUsesAt(item, inlineMods)...)
		}
		return specs
	}
	prefix := ""
	if rest, ok := strings.CutPrefix(text, "crate::"); ok {
		prefix, text = "crate::", rest
	} else {
		supers := 0
		for {
			rest, ok := strings.CutPrefix(text, "super::")
			if !ok {
				break
			}
			supers++
			text = rest
		}
		if supers > inlineMods {
			prefix = strings.Repeat("super::", supers-inlineMods)
		}
	}
	if prefix == "" {
		return nil
	}
	items := []string{text}
	if group, ok := strings.CutPrefix(text, "{"); ok {
		items = splitRustGroup(strings.TrimSuffix(group, "}"))
	}
	var specs []string
	for _, item := range items {
		item, _, _ = strings.Cut(strings.TrimSpace(item), " as ")
		module, _, _ := strings.Cut(item, "::")
		module = strings.TrimPrefix(strings.TrimSpace(module), "r#")
		if module == "" || module == "self" || module == "*" || strings.ContainsAny(module, "{} ") {
			continue
		}
		specs = append(specs, prefix+module)
	}
	return specs
}

// splitRustGroup splits the items of a use group at commas outside nested braces.
func splitRustGroup(group string) []string {
	var items []string
	depth, start := 0, 0
	for i, c := range group {
		switch c {
		case '{':
			depth++
		case '}':
			depth--
		case ',':
			if depth == 0 {
				items = append(items, group[start:i])
				start = i + 1
			}
		}
	}
	return append(items, group[start:])
}

var rustCrateRoot = regexp.MustCompile(`(?:^|/)(?:src/(?:lib|main)\.rs|src/bin/[^/]+\.rs|src/bin/[^/]+/main\.rs|(?:examples|tests|benches)/[^/]+\.rs|(?:examples|tests|benches)/[^/]+/main\.rs|build\.rs)$`)

// rustModuleDir is the directory that holds a file's child modules.
func rustModuleDir(name string) string {
	if path.Base(name) == "mod.rs" || rustCrateRoot.MatchString(name) {
		return path.Dir(name)
	}
	return strings.TrimSuffix(name, ".rs")
}

// rustRoots are the crate roots a `crate::` path of this file may refer to.
func rustRoots(name string) []string {
	if rustCrateRoot.MatchString(name) {
		return []string{name}
	}
	for dir := path.Dir(name); dir != "." && dir != "/"; dir = path.Dir(dir) {
		parent := path.Base(path.Dir(dir))
		switch {
		case path.Base(dir) == "src":
			return []string{path.Join(dir, "lib.rs"), path.Join(dir, "main.rs")}
		case parent == "bin" && path.Base(path.Dir(path.Dir(dir))) == "src",
			parent == "examples", parent == "tests", parent == "benches":
			return []string{path.Join(dir, "main.rs")}
		}
	}
	return nil
}

func (r *resolver) rust(f *file, spec string, inputs map[string]facts) {
	dir := rustModuleDir(f.Path)
	var declarers []string
	module, fromRoot := strings.CutPrefix(spec, "crate::")
	if fromRoot {
		declarers = rustRoots(f.Path)
		if len(declarers) == 0 {
			return
		}
		dir = rustModuleDir(declarers[0])
	} else if rest, ok := strings.CutPrefix(spec, "super::"); ok {
		for module = rest; ; module = rest {
			dir = path.Dir(dir)
			if rest, ok = strings.CutPrefix(module, "super::"); !ok {
				break
			}
		}
		// The parent module's file: a sibling `<dir>.rs`, `<dir>/mod.rs` or the crate root.
		declarers = []string{dir + ".rs", path.Join(dir, "mod.rs"), path.Join(dir, "lib.rs"), path.Join(dir, "main.rs")}
	}
	// A path may name an item rather than a module. Only link an explicit declaration.
	if declarers != nil && !slices.ContainsFunc(declarers, func(name string) bool {
		return slices.Contains(inputs[name].Rust, module)
	}) {
		return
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
		f.Signals = append(f.Signals, "partial parse")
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
