import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ENV_AGENT_DIR } from '../../packages/coding-agent/dist/config.js';

// Same loopback protocol as ciel-smoke.mjs. Never inherit provider credentials.
/** @param {{prompt:string, tools?:string, initial?:string, steps?:Array<{name:string,args:Record<string,unknown>}>}} options */
export async function runLocal({ prompt, tools, initial, steps = [] }) {
	const home = mkdtempSync(join(tmpdir(), 'ciel-measure-'));
	const cwd = join(home, 'project');
	const profile = join(home, 'profile');
	const requests = [];
	const server = createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		requests.push(JSON.parse(body));
		const step = steps[requests.length - 1];
		const delta = step ? { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function',
			function: { name: step.name, arguments: JSON.stringify(step.args) } }] } : { content: 'done' };
		const choice = { index: 0, delta, finish_reason: step ? 'tool_calls' : 'stop' };
		const event = { id: `chatcmpl-${requests.length}`, object: 'chat.completion.chunk', model: 'local', choices: [choice] };
		response.writeHead(200, { 'Content-Type': 'text/event-stream' });
		response.end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
	});
	try {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		mkdirSync(cwd);
		mkdirSync(profile);
		const file = join(cwd, 'test.rs');
		if (initial !== undefined) writeFileSync(file, initial);
		const fixture = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', models: [{ id: 'local' }] };
		writeFileSync(join(profile, 'models.json'), JSON.stringify({ providers: { fixture } }));
		writeFileSync(join(profile, 'auth.json'), JSON.stringify({ fixture: { type: 'api_key', key: 'fixture-only' } }));
		const root = resolve(import.meta.dirname, '../../packages/coding-agent');
		const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const result = promisify(execFile)(process.execPath, [join(root, manifest.bin.ciel), '--no-session', '--no-extensions',
			'--model', 'fixture/local', ...(tools ? ['--tools', tools] : []), '-p', prompt], {
			cwd, timeout: 60000, env: { HOME: home, [ENV_AGENT_DIR]: profile, PATH: '', CIEL_OFFLINE: '1' }
		});
		// Print mode waits for EOF before the first request.
		result.child.stdin.end();
		await result;
		if (requests.length !== steps.length + 1) throw new Error('Unexpected model request count');
		return { requests, content: initial === undefined ? undefined : readFileSync(file, 'utf8') };
	} finally {
		server.close();
		rmSync(home, { recursive: true, force: true });
	}
}
