"""Aggregate the selected branches without saving session contents."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
import os
import re
import shlex
import sys

from edits import classify_failure_issue, summarize_diff
from reads import Config, FileStats, Intent, ReadCall, analyze, replay_pair
from search import paths_from_result, search_signature, walk_ahead
from tool_io import iter_tool_invocations


def bash_stats(command, utilities, flags, constructs):
    # Adapted from bash_corpus_stats: only retain utility names and flag keys.
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:
        constructs['unparsed'] += 1
        return None
    utility = first = None
    for word in words:
        if word in (';', '|', '&&', '||', '&', '(', ')'):
            constructs[word] += 1
            utility = None
        elif not utility:
            if '=' in word:
                continue
            name = os.path.basename(word)
            utility = name if re.fullmatch(r'[\w.+-]{1,48}', name) else '<dynamic>'
            utilities[utility] += 1
            first = first or utility
        elif re.fullmatch(r'--?[a-zA-Z][\w-]*', word.split('=')[0]):
            flags[utility][word.split('=')[0]] += 1
    return first


def read_range(call):
    text = call.result_text
    if not text or text.startswith('[Line ') or call.arguments.get('limit') == 0:
        return None
    start = max(1, call.arguments.get('offset') or 1)
    footer = re.search(r'\n\n\[Showing lines (\d+)-(\d+) of (\d+).*?\]$', text)
    if footer:
        start, end, total = map(int, footer.groups())
        text = text[:footer.start()]
    else:
        footer = re.search(r'\n\n\[(\d+) more lines in file\. Use offset=\d+ to continue\.\]$', text)
        if footer:
            text = text[:footer.start()]
        end = start + text.count('\n')
        total = end + (int(footer[1]) if footer else 0)
    return start, end, total, len(text.encode()), (len(text) + 3) // 4


def read_report(groups, mode, max_lines, max_bytes):
    intervals = defaultdict(list)
    delivered = 0
    simulations = {cap: Counter() for cap in sorted({250, 500, 750, 1000, 1500, max_lines})}
    for key, group in groups.items():
        calls = []
        size = lines = tokens = byte_count = 0
        for seq, (limit, (a, b, total, length, estimated)) in enumerate(group):
            size = max(size, total)
            lines += b - a + 1
            tokens += estimated
            byte_count += length
            intervals[key].append((seq, a, b, 'range' if limit or a > 1 else 'default'))
            intent = Intent('range', a, a + limit - 1 if limit else None)
            calls.append(ReadCall(seq, intent, key[1], a, b, total, estimated, b < total))
        delivered += lines
        if mode == 'optimize-read':
            stats = FileStats(size, tokens / lines, byte_count / lines)
            for cap, row in simulations.items():
                cost, kept = replay_pair(calls, stats, Config(cap, cap, max_bytes))
                row.update(estimatedTokens=round(cost), calls=kept)
    stats = analyze(intervals)
    covered = sum(pair['covered'] for pair in stats['eligible'])
    result = dict(delivered=delivered, distinct=covered, repeated=delivered-covered,
                  followups=stats['followup_pos'], groups=len(groups))
    if mode == 'optimize-read':
        result.update(baseline=max_lines, simulations=simulations)
    return result


def main(mode, max_lines, max_bytes):
    groups, searches = defaultdict(list), defaultdict(Counter)
    issues, totals, daily = Counter(), Counter(), defaultdict(Counter)
    utilities, flags, constructs = Counter(), defaultdict(Counter), Counter()
    for session_id, line in enumerate(sys.stdin):
        session = json.loads(line)
        cwd = session.get('cwd') or '.'
        versions, previous = Counter(), {}
        calls, queries = [], []
        turn = 0
        if mode == 'plot':
            for entry in session['entries']:
                msg = entry.get('message', {})
                if msg.get('role') == 'toolResult':
                    day = datetime.fromtimestamp(msg['timestamp']/1000, timezone.utc).date().isoformat()
                    daily[day][msg['toolName']] += 1
            continue
        for call in iter_tool_invocations(session['entries']):
            if call is None:
                turn += 1
                continue
            name, args = call.tool_name, call.arguments
            path = os.path.normpath(os.path.join(cwd, call.path_hint or '.'))
            if name == 'edit':
                totals['attempts'] += 1
                if call.is_error:
                    totals['errors'] += 1
                    issues[classify_failure_issue(call.result_text)] += 1
                else:
                    summary = summarize_diff(call.diff)
                    issues[summary.category or 'other-success'] += 1
                    if summary.small:
                        totals['small'] += 1
                        if previous.get(path):
                            totals['smallAfterFailure'] += 1
                previous[path] = call.is_error
            if name == 'bash':
                utility = bash_stats(args.get('command', ''), utilities, flags, constructs)
                if utility in ('rg', 'fd', 'grep', 'find'):
                    name = utility
            if call.is_error:
                continue
            if name in ('edit', 'write'):
                versions[path] += 1
            if name == 'read' and mode in ('reads', 'optimize-read'):
                interval = read_range(call)
                if interval:
                    groups[((session_id, turn, versions[path]), path)].append((args.get('limit'), interval))
            if mode == 'search':
                if name in ('rg', 'fd', 'find', 'grep', 'ciel_map'):
                    paths = paths_from_result(name, call.result_text, cwd)
                    queries.append((len(calls), turn, name, search_signature(args), paths))
                    name = 'search'
                elif name in ('read', 'edit'):
                    args = {'path': path}
                calls.append((turn, name, args, None))
        for index, turn, name, signature, paths in queries:
            result = walk_ahead(calls, index, signature, paths, turn + 1)
            searches[name][result['outcome']] += 1
    if mode == 'plot':
        peak = max((max(counts.values()) for counts in daily.values()), default=1)
        for day, counts in sorted(daily.items()):
            for tool, count in counts.most_common():
                print(day, tool, '#' * max(1, round(40 * count / peak)), count)
        return
    if mode in ('reads', 'optimize-read'):
        result = read_report(groups, mode, max_lines, max_bytes)
    else:
        result = {'edits': dict(totals=totals, issues=issues), 'search': searches,
                  'bash': dict(utilities=utilities, flags=flags, constructs=constructs)}[mode]
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
