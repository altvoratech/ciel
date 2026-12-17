//! Parse Bash for display only. The shell always receives the original script.
use serde_json::{Value, json};
use std::io::{self, Read};
use tree_sitter::{Node, Parser};

fn main() {
    let mut source = String::new();
    if io::stdin().take(65537).read_to_string(&mut source).is_ok() && source.len() <= 65536 {
        println!("{}", json!(view(&source)));
    }
}

fn view(source: &str) -> Option<Vec<Value>> {
    let mut parser = Parser::new();
    parser
        .set_language(&tree_sitter_bash::LANGUAGE.into())
        .ok()?;
    let mut tree = parser.parse(source, None)?;
    if tree.root_node().has_error() || source.contains("<<") {
        return None;
    }
    // tree-sitter-bash 0.25 can consume `c\nd` as one command in
    // `a | b | c\nd && e`. Mark only bare separators between words, never
    // newlines inside quoted arguments, substitutions or continuations.
    let mut separators = Vec::new();
    find_separators(tree.root_node(), source, &mut separators, 0)?;
    let mut marked = String::new();
    let source = if separators.is_empty() {
        source
    } else {
        let mut start = 0;
        for end in separators {
            marked.push_str(&source[start..end]);
            marked.push(';');
            start = end;
        }
        marked.push_str(&source[start..]);
        tree = parser.parse(&marked, None)?;
        if tree.root_node().has_error() {
            return None;
        }
        &marked
    };
    let root = tree.root_node();
    let mut rows = Vec::new();
    for child in root.children(&mut root.walk()) {
        match child.kind() {
            "comment" | ";" => continue,
            "&" => return None, // A background job need not finish with its parent.
            _ => collect(child, source, "", &mut rows, 0)?,
        }
    }
    (!rows.is_empty()).then_some(rows)
}

fn find_separators(node: Node, source: &str, found: &mut Vec<usize>, depth: usize) -> Option<()> {
    if depth > 64 || found.len() > 128 {
        return None;
    }
    if node.start_position().row != node.end_position().row {
        match node.kind() {
            "program" | "list" | "pipeline" | "redirected_statement" => {
                for child in node.named_children(&mut node.walk()) {
                    find_separators(child, source, found, depth + 1)?;
                }
            }
            "command" => {
                let mut start = node.start_byte();
                for child in node.children(&mut node.walk()) {
                    let gap = &source[start..child.start_byte()];
                    if gap.contains('\n') && gap.trim().is_empty() {
                        found.push(start);
                    }
                    start = child.end_byte();
                }
            }
            _ => {}
        }
    }
    Some(())
}

// Keep short-circuit operators on the right operand. Pipes inside arguments,
// quoted strings and command substitutions are not top-level pipeline stages.
fn collect(
    node: Node,
    source: &str,
    condition: &str,
    rows: &mut Vec<Value>,
    depth: usize,
) -> Option<()> {
    if depth > 64 || rows.len() >= 128 {
        return None;
    }
    let body = if node.kind() == "redirected_statement" {
        node.child_by_field_name("body")?
    } else {
        node
    };
    // The grammar may nest a list under a pipeline. Walk its operators in
    // source order so `a | b | c && d` always has three stages followed by d.
    if matches!(body.kind(), "list" | "pipeline") {
        let mut operator = condition;
        for (index, child) in body.children(&mut body.walk()).enumerate() {
            if index % 2 == 0 {
                collect(child, source, operator, rows, depth + 1)?;
            } else {
                operator = child.kind();
                if !matches!(operator, "|" | "&&" | "||") {
                    return None;
                }
            }
        }
        if node != body {
            let last = &mut rows.last_mut()?["stages"].as_array_mut()?.last_mut()?["text"];
            *last = json!(format!(
                "{}{}",
                last.as_str()?,
                &source[body.end_byte()..node.end_byte()]
            ));
        }
        return Some(());
    }
    let group = matches!(
        body.kind(),
        "for_statement" | "if_statement" | "while_statement"
    );
    if condition == "|" {
        let row = rows.last_mut()?;
        if group || row["group"] == true {
            return None;
        }
        let stages = row["stages"].as_array_mut()?;
        if stages.len() >= 128 {
            return None;
        }
        stages.push(stage(node, source)?);
    } else {
        rows.push(
            json!({"condition": condition, "stages": [stage(node, source)?], "group": group}),
        );
    }
    Some(())
}

fn stage(node: Node, source: &str) -> Option<Value> {
    let original = &source[node.byte_range()];
    let text = match node.kind() {
        "command" => {
            let name = node.child_by_field_name("name")?;
            if name.start_byte() != node.start_byte()
                || node.child_by_field_name("redirect").is_some()
            {
                original.to_owned()
            } else {
                let args: Vec<_> = node
                    .children_by_field_name("argument", &mut node.walk())
                    .map(|arg| &source[arg.byte_range()])
                    .collect();
                match &source[name.byte_range()] {
                    "echo" | "printf" if !args.first().is_some_and(|arg| arg.starts_with('-')) => {
                        format!("print({})", args.join(", "))
                    }
                    "head" | "tail" => {
                        let count = match args.as_slice() {
                            [] => Some("10"),
                            [n] => n.strip_prefix("-n").or_else(|| n.strip_prefix('-')),
                            ["-n", n] => Some(*n),
                            _ => None,
                        };
                        match count
                            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                        {
                            Some(n) if original.starts_with("head") => format!("primeiras {n}"),
                            Some(n) => format!("últimas {n}"),
                            None => original.to_owned(),
                        }
                    }
                    _ => original.to_owned(),
                }
            }
        }
        "redirected_statement" if node.child_by_field_name("body")?.kind() == "command" => {
            original.to_owned()
        }
        "variable_assignment"
        | "declaration_command"
        | "test_command"
        | "unset_command"
        | "for_statement"
        | "if_statement"
        | "while_statement" => original.to_owned(),
        _ => return None,
    };
    Some(
        json!({"text": text, "first": node.start_position().row + 1, "last": node.end_position().row + 1}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separates_three_stage_pipelines_from_conditionals() {
        let rows = view("set -o pipefail\necho 'um | dois' | grep tres | tail -n 2\nfalse && echo pulado || echo fim").unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[1]["stages"][2]["text"], "últimas 2");
        assert_eq!(rows[2]["stages"][0]["text"], "false");
        assert_eq!(rows[2]["stages"][0]["first"], 3);
        let rows = view("a | b | c && echo 'd\ne'").unwrap();
        assert_eq!(rows[0]["stages"].as_array().unwrap().len(), 3);
        assert_eq!(rows[1]["condition"], "&&");
        assert_eq!(rows[1]["stages"][0]["text"], "print('d\ne')");
    }

    #[test]
    fn distinguishes_control_operators_from_data() {
        let rows =
            view("echo 'a | b; c' && git diff | tail -n 2 || printf '%s' \"$(a | b)\"").unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["stages"][0]["text"], "print('a | b; c')");
        assert_eq!(rows[1]["condition"], "&&");
        assert_eq!(rows[1]["stages"][1]["text"], "últimas 2");
        assert_eq!(rows[2]["condition"], "||");
        assert_eq!(rows[2]["stages"][0]["text"], "print('%s', \"$(a | b)\")");
    }

    #[test]
    fn preserves_targets_and_ambiguous_options() {
        let rows =
            view("echo ok > out\ncat a | head -3 > b\ntail -f file\nprintf -v dst ok").unwrap();
        assert_eq!(rows[0]["stages"][0]["text"], "echo ok > out");
        assert_eq!(rows[1]["stages"][1]["text"], "primeiras 3 > b");
        assert_eq!(rows[2]["stages"][0]["text"], "tail -f file");
        assert_eq!(rows[2]["stages"][0]["first"], 3);
        assert_eq!(rows[3]["stages"][0]["text"], "printf -v dst ok");
    }

    #[test]
    fn falls_back_to_original_for_unreliable_boundaries() {
        for script in [
            "false & wait",
            "echo '",
            "a |& b",
            "(a; b)",
            "cat <<EOF\nx | y\nEOF\n",
        ] {
            assert!(view(script).is_none(), "{script}");
        }
    }
}
