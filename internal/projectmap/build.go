// Adapted from Project Map for the Ciel runtime.
package projectmap

import (
	"path"
	"slices"
	"strings"

	"github.com/tree-sitter/go-tree-sitter"
)

// The graph only contains files in the inventory. For a missing generated
// import, retain the output name on the edge to its producer.
type buildEdge struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"`
	Output string `json:"output,omitempty"`
}

func (r *resolver) buildLink(f *file, edge buildEdge) {
	if edge.Path == f.Path || r.Files[edge.Path] == nil || slices.Contains(f.Build, edge) {
		return
	}
	f.Build = append(f.Build, edge)
	r.connectAs(f, edge.Path, []string{edge.Path}, "build")
}

func (r *resolver) linkGenerated() {
	for _, f := range r.Files {
		f.Unresolved = slices.DeleteFunc(f.Unresolved, func(spec string) bool {
			if !strings.HasPrefix(spec, "./") && !strings.HasPrefix(spec, "../") {
				return false
			}
			output := path.Join(path.Dir(f.Path), cleanSpec(spec))
			producer := r.producers[output]
			if producer == "" || producer == f.Path {
				return false
			}
			r.buildLink(f, buildEdge{Path: producer, Kind: "generated", Output: output})
			return true
		})
	}
}

func (f *facts) buildCall(src []byte, args *tree_sitter.Node) {
	arg := args.NamedChild(0)
	if arg == nil {
		return
	}
	fn := args.Parent().ChildByFieldName("function").Utf8Text(src)
	b := buildPaths{src: src, dir: path.Dir(f.Path)}
	switch fn {
	case "Bun.build":
		if arg.Kind() != "object" {
			return
		}
		for i := uint(0); i < arg.NamedChildCount(); i++ {
			pair := arg.NamedChild(i)
			if pair.Kind() != "pair" || pair.ChildByFieldName("key").Utf8Text(src) != "entrypoints" {
				continue
			}
			items := pair.ChildByFieldName("value")
			if items == nil || items.Kind() != "array" {
				continue
			}
			for j := uint(0); j < items.NamedChildCount(); j++ {
				f.Build = append(f.Build, buildEdge{Path: b.resolve(items.NamedChild(j), 0), Kind: "entry"})
			}
		}
	case "Bun.write", "fs.writeFile", "fs.writeFileSync":
		b.output = true
		name := b.resolve(arg, 0)
		if name == "" {
			return
		}
		f.Outputs = append(f.Outputs, name)
	case "Bun.file", "fs.readFile", "fs.readFileSync":
		if fn == "Bun.file" {
			// A BunFile can also be a destination. Require an actual read.
			member := args.Parent().Parent()
			if member.Kind() != "member_expression" || member.Parent().Kind() != "call_expression" {
				return
			}
			switch member.ChildByFieldName("property").Utf8Text(src) {
			case "text", "json", "bytes", "arrayBuffer", "stream":
			default:
				return
			}
		}
		if values := b.mapValues(arg); values != nil {
			for i := uint(0); i < values.NamedChildCount(); i++ {
				b.value = values.NamedChild(i)
				f.Build = append(f.Build, buildEdge{Path: b.resolve(arg, 0), Kind: "read"})
			}
			return
		}
		f.Build = append(f.Build, buildEdge{Path: b.resolve(arg, 0), Kind: "read"})
	}
}

type buildPaths struct {
	src    []byte
	dir    string
	output bool
	param  uintptr
	value  *tree_sitter.Node
}

// ["page.html", "style.css"].map(file => Bun.file(path.join(dir, file)).text())
func (b *buildPaths) mapValues(arg *tree_sitter.Node) *tree_sitter.Node {
	parts := arg.ChildByFieldName("arguments")
	if parts == nil || parts.NamedChildCount() < 2 {
		return nil
	}
	n := parts.NamedChild(parts.NamedChildCount() - 1)
	if n.Kind() != "identifier" {
		return nil
	}
	for arrow := arg.Parent(); arrow != nil; arrow = arrow.Parent() {
		if arrow.Kind() == "statement_block" {
			return nil
		}
		if arrow.Kind() != "arrow_function" {
			continue
		}
		param := arrow.ChildByFieldName("parameter")
		if params := arrow.ChildByFieldName("parameters"); params != nil && params.NamedChildCount() == 1 {
			param = params.NamedChild(0).ChildByFieldName("pattern")
		}
		args := arrow.Parent()
		if param == nil || param.Utf8Text(b.src) != n.Utf8Text(b.src) || args.Kind() != "arguments" {
			return nil
		}
		fn := args.Parent().ChildByFieldName("function")
		if fn == nil || fn.Kind() != "member_expression" || fn.ChildByFieldName("property").Utf8Text(b.src) != "map" {
			return nil
		}
		items := fn.ChildByFieldName("object")
		if items.Kind() == "identifier" {
			items = b.binding(items)
		}
		if items != nil && items.Kind() == "array" {
			b.param = n.Id()
			return items
		}
		return nil
	}
	return nil
}

func (b buildPaths) literal(n *tree_sitter.Node) string {
	if n == nil || (n.Kind() != "string" && n.Kind() != "template_string") {
		return ""
	}
	s := n.Utf8Text(b.src)
	if len(s) < 2 || strings.Contains(s, "${") || strings.Contains(s, `\`) || s[0] != s[len(s)-1] {
		return ""
	}
	return s[1 : len(s)-1]
}

// Resolve only expressions anchored to the current module, never process.cwd().
func (b buildPaths) resolve(n *tree_sitter.Node, depth int) string {
	if n == nil || depth > 20 {
		return ""
	}
	switch n.Kind() {
	case "member_expression", "identifier":
		name := n.Utf8Text(b.src)
		if name == "import.meta.dir" || name == "import.meta.dirname" || name == "__dirname" {
			return b.dir
		}
		if n.Kind() == "identifier" {
			return b.resolve(b.binding(n), depth+1)
		}
	case "binary_expression":
		// A configurable writer may declare a static default output directory.
		if op := n.ChildByFieldName("operator"); b.output && op != nil && op.Utf8Text(b.src) == "??" {
			return b.resolve(n.ChildByFieldName("right"), depth+1)
		}
	case "call_expression":
		fn := n.ChildByFieldName("function").Utf8Text(b.src)
		if fn != "path.join" && fn != "path.resolve" {
			return ""
		}
		args := n.ChildByFieldName("arguments")
		base := b.resolve(args.NamedChild(0), depth+1)
		if base == "" {
			return ""
		}
		for i := uint(1); i < args.NamedChildCount(); i++ {
			arg := args.NamedChild(i)
			if arg.Id() == b.param {
				arg = b.value
			} else if arg.Kind() == "identifier" {
				arg = b.binding(arg)
			}
			part := b.literal(arg)
			if part == "" || path.IsAbs(part) {
				return ""
			}
			base = path.Join(base, part)
			if base == ".." || strings.HasPrefix(base, "../") {
				return ""
			}
		}
		return base
	}
	return ""
}

// Walk enclosing lexical scopes, not unrelated functions with similar names.
func (b buildPaths) binding(n *tree_sitter.Node) *tree_sitter.Node {
	name := n.Utf8Text(b.src)
	for child := n; child != nil; child = child.Parent() {
		parent := child.Parent()
		if parent == nil {
			break
		}
		switch parent.Kind() {
		case "program", "statement_block":
			for prev := child.PrevNamedSibling(); prev != nil; prev = prev.PrevNamedSibling() {
				if prev.Kind() != "lexical_declaration" && prev.Kind() != "variable_declaration" {
					continue
				}
				for i := uint(0); i < prev.NamedChildCount(); i++ {
					decl := prev.NamedChild(i)
					id := decl.ChildByFieldName("name")
					if id != nil && id.Utf8Text(b.src) == name {
						if prev.Child(0).Kind() != "const" {
							return nil
						}
						return decl.ChildByFieldName("value")
					}
				}
			}
		case "arrow_function", "function_declaration", "function_expression", "method_definition":
			if id := parent.ChildByFieldName("parameter"); id != nil && id.Utf8Text(b.src) == name {
				return nil
			}
			if params := parent.ChildByFieldName("parameters"); params != nil {
				for i := uint(0); i < params.NamedChildCount(); i++ {
					if id := params.NamedChild(i).ChildByFieldName("pattern"); id != nil && id.Utf8Text(b.src) == name {
						return nil
					}
				}
			}
		}
	}
	return nil
}
