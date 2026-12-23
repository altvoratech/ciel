// Compare selected user requests in real Ciel exports. Replay recorded outcomes, never scripts or commands.
// Usage: node scripts/ciel-tool-selection.mjs digest-A.html#313 digest-B.html#392
import { readFileSync } from "node:fs";
import { Guardian } from "../packages/coding-agent/dist/core/governance/guardian.js";
import { BuiltinPrompts } from "../packages/coding-agent/dist/core/prompts/loader.js";

function load(path) {
	const html = readFileSync(path, "utf8");
	const marker = '<script id="session-data" type="application/json">';
	const start = html.indexOf(marker);
	const end = html.indexOf("</script>", start);
	if (start < 0 || end < 0) throw new Error(`Missing session data: ${path}`);
	const data = JSON.parse(Buffer.from(html.slice(start + marker.length, end), "base64").toString());
	const entries = new Map(data.entries.map((entry) => [entry.id, entry]));
	const branch = [];
	for (let id = data.leafId; id; ) {
		const entry = entries.get(id);
		if (!entry) throw new Error("Missing or cyclic branch entry");
		entries.delete(id);
		branch.push(entry);
		id = entry.parentId;
	}
	return { digest: data.digest, branch: branch.reverse() };
}

function evaluate(branch, activity) {
	const start = branch.findIndex((entry) => entry.id === activity.entryId);
	if (start < 0) throw new Error("Request outside the exported branch");
	const entries = new Map();
	let leaf;
	const guardian = new Guardian({
		getLeafId: () => leaf?.id ?? null,
		getLeafEntry: () => leaf,
		getEntry: (id) => entries.get(id),
	});
	const prompts = new BuiltinPrompts();
	const direct = new Map();
	const nested = new Map();
	const interventions = [];
	const advisoryAfterSteps = [];
	const thinkingLoops = [];
	const providerStops = [];
	let steps = 0;
	let modelMs = 0;
	let failures = 0;
	let calls = 0;
	let partial = false;
	function count(group, name, failed) {
		group.set(name, (group.get(name) ?? 0) + 1);
		calls++;
		if (failed) failures++;
	}
	for (const entry of branch.slice(start)) {
		const message = entry.message;
		if (leaf && message?.role === "user") break;
		if (message?.role === "assistant") {
			// Only the presence of advice matters. Never access the original machine's paths.
			const options = { cwd: process.cwd(), sections: {}, selectedTools: [], hiddenTools: [] };
			guardian.apply(options, prompts);
			if (options.sections["ciel-guardian"]) {
				interventions.push(calls);
				advisoryAfterSteps.push({ steps, modelMs });
			}
			steps++;
			modelMs += message.durationMs ?? 0;
			if (message.stopReason === "aborted" || message.stopReason === "error") {
				providerStops.push({ step: steps, reason: message.stopReason });
			}
			// The export has final blocks, not original chunk boundaries or network timing.
			guardian.observeStream({ type: "turn_start" });
			for (const block of message.content) {
				if (block.type !== "thinking") continue;
				for (const part of [{ type: "thinking_delta", delta: block.thinking }, { type: "thinking_end" }]) {
					if (guardian.observeStream({ type: "message_update", assistantMessageEvent: part })) thinkingLoops.push(steps);
				}
			}
			guardian.observeStream({ type: "message_end", message });
		}
		if (message?.role === "toolResult") {
			count(direct, message.toolName, message.isError);
			if (message.nestedCalls?.complete === false) partial = true;
			for (const child of message.nestedCalls?.calls ?? []) count(nested, child.name, child.status === "error");
		}
		entries.set(entry.id, entry);
		leaf = entry;
	}
	return { outcome: activity.outcome, steps, modelMs, advisoryAfterSteps, thinkingLoops, providerStops, calls, failures, partial,
		direct: Object.fromEntries(direct), nested: Object.fromEntries(nested), advisoryAfterCalls: interventions };
}

const inputs = process.argv.slice(2);
if (!inputs.length) throw new Error("Expected digest.html#entry [digest.html#entry ...]");
const seen = new Set();
for (const input of inputs) {
	const hash = input.lastIndexOf("#");
	if (hash < 1) throw new Error("Specify the user entry after #");
	const { digest, branch } = load(input.slice(0, hash));
	const activity = digest.activity.find((item) => item.entry === Number(input.slice(hash + 1)));
	if (!activity) throw new Error(`Unknown request: ${input}`);
	const key = `${digest.session}:${activity.entryId}`;
	if (seen.has(key)) throw new Error("Duplicate request snapshot; select distinct user requests");
	seen.add(key);
	console.log(JSON.stringify({ entry: activity.entry, ...evaluate(branch, activity) }));
}
