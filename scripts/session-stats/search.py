# Adapted from analyze_search_relevance.py. See LICENSE.
import json
import os
import re

LOOKAHEAD = 30  # max tool calls to scan after a search
def search_signature(arg_obj: dict) -> tuple:
    """Stable identity key for a search/grep call: (pattern, path-scope).

    `pattern` is the regex/text query. `path` may be a single string or
    list. Skip / offset / limit are deliberately excluded — they're the
    pagination axis we want to detect.
    """
    pattern = arg_obj.get("pattern")
    path = arg_obj.get("path") or arg_obj.get("paths")
    if isinstance(path, list):
        path = tuple(sorted(str(p) for p in path))
    elif isinstance(path, str):
        path = (path,)
    else:
        path = ()
    return (arg_obj.get("action"), pattern or arg_obj.get("query") or arg_obj.get("command"), path)


def search_offset(arg_obj: dict) -> int:
    for key in ("skip", "offset"):
        v = arg_obj.get(key)
        if isinstance(v, int):
            return v
        if isinstance(v, str):
            try:
                return int(v)
            except ValueError:
                continue
    return 0



def paths_from_result(tool, text, cwd):
    if tool == "ciel_map":
        try:
            result = json.loads(text)
        except ValueError:
            return []
        items = result.get("items", []) if isinstance(result, dict) else []
        paths = [item if isinstance(item, str) else item.get("path") or item.get("file")
                 for item in items if isinstance(item, (str, dict))]
    else:
        paths = [re.split(r":\d+:|:\s|:\d+$", line, 1)[0] for line in text.splitlines()]
    return list(dict.fromkeys(os.path.normpath(os.path.join(cwd, p)) for p in paths if p))

def walk_ahead(calls, idx, sig, paths, cutoff_seq) -> dict:
    """Scan forward from `idx` and classify what the model did with the result list."""
    path_to_index = {p: i for i, p in enumerate(paths)}
    deepest_index: int | None = None
    next_page = False
    refined = False
    engaged_count = 0

    upper = min(len(calls), idx + 1 + LOOKAHEAD)
    for j in range(idx + 1, upper):
        seq, tool, arg, _result = calls[j]
        if cutoff_seq is not None and seq >= cutoff_seq:
            break


        if tool in ("read", "edit"):
            path = arg.get("path")
            if path is not None and path in path_to_index:
                deepest_index = max(deepest_index or 0, path_to_index[path])
                engaged_count += 1
            continue

        if tool == "search":
            other_sig = search_signature(arg)
            if other_sig == sig and search_offset(arg) > 0:
                next_page = True
                # Don't break — model may also read something afterward.
                continue
            if other_sig != sig:
                # Different query — flag as potential refinement, but keep
                # scanning in case the model later reads from THIS list.
                refined = True
            continue

    # Outcome label.
    if deepest_index is not None:
        outcome = "engaged"
    elif next_page:
        outcome = "next-page"
    elif refined:
        outcome = "refined"
    else:
        outcome = "abandoned"

    return {
        "outcome": outcome,
        "deepest_index": deepest_index,
        "engaged_count": engaged_count,
        "next_page": next_page,
        "refined": refined,
    }
