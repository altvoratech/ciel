# Adapted from analyze_selector_reads, read_optimizer and optimize_read_config. See LICENSE.
from collections import Counter
from typing import NamedTuple

def merge_intervals(ivs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Merge overlapping / adjacent intervals. Inclusive bounds."""
    if not ivs:
        return []
    ivs = sorted(ivs)
    out = [ivs[0]]
    for s, e in ivs[1:]:
        ls, le = out[-1]
        if s <= le + 1:  # touching or overlapping
            out[-1] = (ls, max(le, e))
        else:
            out.append((s, e))
    return out


def classify_followup(s: int, e: int, init_s: int, init_e: int) -> str:
    """Where does follow-up [s,e] land relative to initial [init_s, init_e]?"""
    if s >= init_s and e <= init_e:
        return "inside"
    if s > init_e + 1:
        return "gap-above"
    if e < init_s - 1:
        return "gap-below"
    if e > init_e and s >= init_s:
        return "forward"
    if s < init_s and e <= init_e:
        return "backward"
    # Spans both sides of initial range.
    return "both"

def analyze(by_key: dict) -> dict:
    """Compute coverage statistics over (session, file) groups whose FIRST
    read is a numeric range."""
    eligible: list[dict] = []
    first_kind_counts: Counter = Counter()
    # Position counter across all follow-ups (not just first one).
    followup_positions: Counter = Counter()
    for (session, base), reads in by_key.items():
        first = reads[0]
        _, s0, e0, kind0 = first
        first_kind_counts[kind0] += 1
        if kind0 not in ("range", "default") or s0 is None or e0 is None:
            continue
        followups = reads[1:]

        intervals = [(s0, e0)]
        followup_kinds: list[str] = []
        first_followup_pos: str | None = None

        for _, s, e, k in followups:
            followup_kinds.append(k)
            # `range` (explicit) and `default` (bare path → first page) both
            # contribute a known interval to coverage. `raw`/`conflicts`
            # have no line bounds so we skip them here.
            if k not in ("range", "default") or s is None or e is None:
                continue
            pos = classify_followup(s, e, s0, e0)
            followup_positions[pos] += 1
            if first_followup_pos is None:
                first_followup_pos = pos
            intervals.append((s, e))

        merged = merge_intervals(intervals)
        covered_lines = sum(e - s + 1 for s, e in merged)
        init_size = e0 - s0 + 1
        regions = len(merged)
        # Span = bounding box length, gaps = span - covered.
        bbox = (merged[0][0], merged[-1][1])
        span = bbox[1] - bbox[0] + 1
        gap_lines = span - covered_lines
        extra_lines = max(0, covered_lines - init_size)  # new lines past initial

        eligible.append(
            {
                "session": session,
                "file": base,
                "init_start": s0,
                "init_end": e0,
                "init_size": init_size,
                "n_followups": len(followups),
                "n_range_followups": sum(
                    1 for k in followup_kinds if k in ("range", "default")
                ),
                "n_raw_followups": sum(1 for k in followup_kinds if k == "raw"),
                "first_followup_pos": first_followup_pos,
                "intervals": merged,
                "regions": regions,
                "covered": covered_lines,
                "extra_lines": extra_lines,
                "span": span,
                "gap_lines": gap_lines,
            }
        )
    return {
        "eligible": eligible,
        "first_kind": dict(first_kind_counts),
        "followup_pos": dict(followup_positions),
    }

ROUNDTRIP_OVERHEAD = 200
class Intent(NamedTuple):
    kind: str  # 'bare' | 'range' | 'raw' | 'conflicts' | 'other'
    start: int | None  # requested start line (1-indexed) — only meaningful for 'range'
    end: int | None  # requested end line  (1-indexed, inclusive) — None = open-ended
def subtract(s: int, e: int, ivs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Return [s,e] minus the union of `ivs` as a list of remaining intervals."""
    out = [(s, e)]
    for ls, le in ivs:
        new = []
        for a, b in out:
            if le < a or ls > b:
                new.append((a, b))
                continue
            if ls > a:
                new.append((a, ls - 1))
            if le < b:
                new.append((le + 1, b))
        out = new
        if not out:
            break
    return out

class ReadCall(NamedTuple):
    seq: int
    intent: Intent
    base: str
    actual_a: int | None  # what came back: lines [actual_a, actual_b]
    actual_b: int | None
    file_total: int | None  # from footer
    tokens: int  # observed result tokens
    was_truncated: bool  # [Output truncated marker present

class FileStats(NamedTuple):
    size_lines: int  # best-effort estimate
    tokens_per_line: float
    bytes_per_line: float  # only when we can derive (currently we can't, so fallback)

class Config(NamedTuple):
    default_page: int  # lines returned for a bare path read
    line_cap: int  # absolute max lines per read
    byte_cap: int  # max bytes per read (modelled as line cap via bytes_per_line)
def effective_returned(
    rc: ReadCall, fs: FileStats, cfg: Config
) -> tuple[int, int] | None:
    """Range the tool actually returns for one call under cfg.

    Honours intent (what the agent asked for), then applies (default_page,
    line_cap, byte_cap, file_size) as bounding constraints. Returns None for
    intents without line bounds (conflicts/other).

    The model is one observed call → one simulated call: we do NOT generate
    synthetic follow-ups when the cap shrinks the response. If the original
    session needed more lines, those follow-ups will appear as their own
    observed calls in the same pair.
    """
    intent = rc.intent
    size = max(fs.size_lines, 1)
    if intent.kind == "bare":
        start, end_intent = 1, cfg.default_page
    elif intent.kind == "range":
        start = intent.start or 1
        end_intent = (
            intent.end if intent.end is not None else (start + cfg.default_page - 1)
        )
    elif intent.kind == "raw":
        start, end_intent = 1, size
    else:
        return None
    end = min(end_intent, size, start + cfg.line_cap - 1)
    if fs.bytes_per_line > 0:
        end = min(end, start + max(1, int(cfg.byte_cap / fs.bytes_per_line)) - 1)
    if end < start:
        end = start
    return (start, end)

def chunk_range(s: int, e: int, fs: FileStats, cfg: Config) -> list[tuple[int, int]]:
    """Break [s, e] into chunks no larger than (line_cap, byte_cap)."""
    max_per_call = cfg.line_cap
    if fs.bytes_per_line > 0:
        max_per_call = min(max_per_call, max(1, int(cfg.byte_cap / fs.bytes_per_line)))
    out: list[tuple[int, int]] = []
    cur = s
    while cur <= e:
        end = min(cur + max_per_call - 1, e)
        out.append((cur, end))
        cur = end + 1
    return out


def replay_pair(reads: list[ReadCall], fs: FileStats, cfg: Config) -> tuple[float, int]:
    """Estimated tokens + calls for one (session, file).

    Two-phase replay:
      1. For every observed call, compute the new returned range under cfg.
         Drop if fully covered; otherwise charge tokens + roundtrip and fold
         it into the simulated coverage.
      2. Compare simulated coverage against what the agent ACTUALLY received
         (union of observed returned ranges). Any shortfall is filled by
         synthetic chunks at (line_cap, byte_cap) granularity, charged at
         tokens + roundtrip. Phase 2 prevents the simulator from claiming
         free savings by silently returning fewer lines than the agent
         demonstrably needed.
    """
    covered: list[tuple[int, int]] = []
    observed_needed: list[tuple[int, int]] = []
    total = 0.0
    kept = 0
    for rc in reads:
        if (
            rc.actual_a is not None
            and rc.actual_b is not None
            and rc.actual_b >= rc.actual_a
        ):
            observed_needed.append((rc.actual_a, rc.actual_b))
        ret = effective_returned(rc, fs, cfg)
        if ret is None:
            continue
        s, e = ret
        if is_covered(covered, (s, e)):
            continue
        total += (e - s + 1) * fs.tokens_per_line
        total += ROUNDTRIP_OVERHEAD
        kept += 1
        covered = add_interval(covered, (s, e))
    # Shortfall: lines the agent originally read that sim never delivered.
    observed_needed = merge_intervals(observed_needed)
    gaps: list[tuple[int, int]] = []
    for need_s, need_e in observed_needed:
        gaps.extend(subtract(need_s, need_e, covered))
    for gap_s, gap_e in gaps:
        for cs, ce in chunk_range(gap_s, gap_e, fs, cfg):
            total += (ce - cs + 1) * fs.tokens_per_line
            total += ROUNDTRIP_OVERHEAD
            kept += 1
            covered = add_interval(covered, (cs, ce))
    return total, kept


def is_covered(intervals: list[tuple[int, int]], target: tuple[int, int]) -> bool:
    s, e = target
    for a, b in intervals:
        if a <= s and e <= b:
            return True
        if a > s:
            return False
    return False


def add_interval(
    intervals: list[tuple[int, int]], item: tuple[int, int]
) -> list[tuple[int, int]]:
    s, e = item
    out: list[tuple[int, int]] = []
    placed = False
    for a, b in intervals:
        if b + 1 < s:
            out.append((a, b))
        elif e + 1 < a:
            if not placed:
                out.append((s, e))
                placed = True
            out.append((a, b))
        else:
            s = min(s, a)
            e = max(e, b)
    if not placed:
        out.append((s, e))
    return out
