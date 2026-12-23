# Adapted from analyze_small_edits.py. See LICENSE.
import re
from dataclasses import dataclass

@dataclass(slots=True)
class DiffSummary:
    small: bool
    added_lines: int
    removed_lines: int
    changed_lines: int
    changed_preview: list[str]
    category: str | None = None


def strip_decorations(line: str) -> str:
    return re.sub(r"^\s*\d+\s+", "", line).strip()


def is_delimiter_line(line: str) -> bool:
    return bool(re.match(r"^[\]}),;]+$", line))


def is_tiny_structural_line(line: str) -> bool:
    if len(line) == 0:
        return True
    if is_delimiter_line(line):
        return True
    if re.match(r"^(pub\s+mod|pub\s+use|mod|use|import|export)\b", line):
        return True
    if re.match(r"^(return|break|continue);$", line):
        return True
    if re.match(r"^[A-Za-z0-9_.$]+\([^)]*\);$", line) and len(line) <= 60:
        return True
    return False


def classify_success_issue(summary: DiffSummary) -> str:
    previews = summary.changed_preview
    if previews and all(len(line) == 0 for line in previews):
        return "blank-line-adjustment"
    if previews and all(is_delimiter_line(line) for line in previews):
        return "delimiter-adjustment"
    if previews and all(
        re.match(r"^(pub\s+mod|pub\s+use|mod|use|import|export)\b", line)
        for line in previews
    ):
        return "import-or-module-tweak"
    if summary.removed_lines == 1 and summary.added_lines == 0:
        return "single-line-delete"
    if summary.added_lines == 1 and summary.removed_lines == 0:
        return "single-line-add"
    if summary.added_lines == 1 and summary.removed_lines == 1:
        return "single-line-replace"
    return "small-structural-fix"


def classify_failure_issue(result_text: str) -> str:
    if re.search(r"identical content|No changes made", result_text, re.IGNORECASE):
        return "no-op-identical"
    if re.search(
        r"Could not find|does not match|not found in",
        result_text,
        re.IGNORECASE,
    ):
        return "context-mismatch"
    if re.search(
        r"Unexpected line in hunk|parse error|SyntaxError", result_text, re.IGNORECASE
    ):
        return "invalid-patch-shape"
    if re.search(r"File not found", result_text, re.IGNORECASE):
        return "missing-file"
    if re.search(r"occurrence|ambiguous", result_text, re.IGNORECASE):
        return "ambiguous-target"
    if re.search(
        r"Validation failed|required property|must have required property",
        result_text,
        re.IGNORECASE,
    ):
        return "invalid-arguments"
    return "other-failure"


def summarize_diff(diff: str | None) -> DiffSummary:
    if not diff:
        return DiffSummary(
            small=False,
            added_lines=0,
            removed_lines=0,
            changed_lines=0,
            changed_preview=[],
        )

    added: list[str] = []
    removed: list[str] = []
    for raw_line in diff.splitlines():
        if raw_line.startswith(("+++", "---", "@@")):
            continue
        if raw_line.startswith("+"):
            added.append(strip_decorations(raw_line[1:]))
            continue
        if raw_line.startswith("-"):
            removed.append(strip_decorations(raw_line[1:]))

    all_changes = [*removed, *added]
    include_blank = previews_need_blank_marker(all_changes)
    previews = [line for line in all_changes if line or include_blank]
    changed_lines = len(added) + len(removed)
    tiny_only = all(is_tiny_structural_line(line) for line in all_changes)
    small = changed_lines > 0 and (
        changed_lines <= 2 or (changed_lines <= 4 and tiny_only)
    )
    preview_slice = previews[:4]
    category = None
    if small:
        category = classify_success_issue(
            DiffSummary(
                small=small,
                added_lines=len(added),
                removed_lines=len(removed),
                changed_lines=changed_lines,
                changed_preview=preview_slice,
            )
        )
    return DiffSummary(
        small=small,
        added_lines=len(added),
        removed_lines=len(removed),
        changed_lines=changed_lines,
        changed_preview=preview_slice,
        category=category,
    )


def previews_need_blank_marker(lines: list[str]) -> bool:
    return any(len(line) == 0 for line in lines)
