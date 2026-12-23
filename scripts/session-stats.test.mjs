import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = join(import.meta.dirname, 'session-stats/audit.ts');

test('local reports follow parents, isolate mutations and do not print message bodies', t => {
	const root = mkdtempSync(join(tmpdir(), 'ciel-stats-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const entries = [{ type: 'session', version: 3, id: 'fixture', cwd: root }];
	let parentId = null;
	function append(message) {
		const id = String(entries.length);
		entries.push({ type: 'message', id, parentId, message: { timestamp: 1000, ...message } });
		parentId = id;
	}
	function call(name, args, text, isError = false, details = {}) {
		const id = 'call-' + entries.length;
		append({ role: 'assistant', content: [{ type: 'toolCall', name, arguments: args, id }], usage: { input: 5, output: 1, cost: { total: 0.5 } } });
		append({ role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text }], isError, details });
	}
	append({ role: 'user', content: 'private-text' });
	const fork = parentId;
	call('write', { path: 'other' }, 'private-text');
	const other = parentId;
	parentId = fork;
	call('ciel_map', { action: 'files', query: 'abc' }, '{"items":["abc.ts"]}');
	call('read', { path: 'abc.ts', limit: 3 }, 'a\nb\nc\n\n[1 more lines in file. Use offset=4 to continue.]');
	call('read', { path: 'abc.ts', offset: 2 }, 'b\nc\nd');
	call('edit', { path: 'abc.ts' }, 'Could not find the exact text', true);
	call('edit', { path: 'abc.ts' }, 'done', false, { diff: '-1 a\n+1 z' });
	call('read', { path: 'abc.ts' }, 'z\nb\nc\nd');
	call('bash', { command: 'rg --files --glob=private-text' }, 'abc.ts');
	call('read', { path: 'abc.ts' }, 'z\nb\nc\nd');
	append({ role: 'user', content: 'private-text' });
	call('read', { path: 'long' }, 'x\n'.repeat(300) + 'x\n\n[Showing lines 1-301 of 500 (50KB limit). Use offset=302 to continue.]');
	writeFileSync(join(root, 'fixture.jsonl'), entries.map(e => JSON.stringify(e)).join('\n') + '\n{"type":');
	function run(mode, ...args) {
		const out = execFileSync(process.execPath, [script, mode, '--session-dir', root, ...args], { encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH } });
		assert.doesNotMatch(out, /private-text/);
		return mode === 'plot' ? out : JSON.parse(out);
	}
	const report = run('audit');
	assert.equal(report.usage.cost, 4.5);
	assert.equal(report.tools.edit.errors, 1);
	assert.equal(report.tools.write, undefined);
	assert.equal(run('tools', '--branch', other).write.calls, 1);
	assert.equal(run('edits').totals.smallAfterFailure, 1);
	assert.equal(run('reads').repeated, 6);
	const searches = run('search');
	assert.equal(searches.ciel_map.engaged, 1);
	assert.equal(searches.rg.engaged, 1);
	assert.equal(run('bash').flags.rg['--glob'], 1);
	assert.match(run('plot'), /read #+ 5/);
	const sim = run('optimize-read').simulations;
	assert.ok(sim[250].calls > sim[2000].calls);
});
