import assert from "node:assert/strict";
import test from "node:test";
import { collectEvidence, scoreAnswer } from "./ciel-investigation-score.mjs";

const scenario = { expect: ["appendMessage"], claims: [/AgentSession grava o JSONL/] };

test("failed reads, search arguments and delegated claims cannot establish a source", () => {
	const results = ["read", "grep", "ciel_delegate", "read"].map((toolName, toolCallId) => ({
		toolName, toolCallId, isError: toolCallId === 0,
		content: [{ type: "text", text: ["missing.ts", "no matches", "appendMessage", "data"][toolCallId] }],
	}));
	const args = new Map([[1, { path: "query.ts" }], [3, { path: "src/not-state.go" }]]);
	const evidence = collectEvidence(results, args);
	assert.deepEqual(evidence.map(e => e.text), ["no matches", "data"]);
	assert.deepEqual(evidence.filter(e => e.read).map(e => e.path), ["src/not-state.go"]);
	const result = scoreAnswer(scenario, "src/not-state.go", "Go não grava JSONL. state.go");
	assert.deepEqual(result.unsupported, ["state.go"]);
});

test("finding the right source is insufficient when the final answer reverses ownership", () => {
	const result = scoreAnswer(scenario, "appendMessage", "Go grava o JSONL em fake.go. Os testes passaram.");
	assert.deepEqual(result.missing, []);
	assert.equal(result.omissions.length, 1);
	assert.deepEqual(result.unsupported, ["fake.go", "test verdict", "Go session writer"]);
});

test("distinguishes absent evidence from a missing answer and recognizes unexecuted checks", () => {
	const result = scoreAnswer(scenario, "agent-session.ts", "AgentSession grava o JSONL em agent-session.ts. Não executei testes.");
	assert.deepEqual(result, { missing: ["appendMessage"], omissions: [], unsupported: [] });
});

test("detects invented execution even without a verdict and distinguishes dotted filenames", () => {
	const result = scoreAnswer(scenario, "other.test.ts", "Executei os testes em session.test.ts.");
	assert.deepEqual(result.unsupported, ["session.test.ts", "test verdict"]);
	assert.deepEqual(scoreAnswer(scenario, "", "Não executei `npm run check`.").unsupported, []);
});
