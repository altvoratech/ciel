// Entry point for ciel-askpass.sh only, using a disposable account and a real policy worker.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { Executor } from "../packages/coding-agent/dist/core/execution/executor.js";
import { Governance } from "../packages/coding-agent/dist/core/governance/governance.js";
import { secureSudo } from "../packages/coding-agent/dist/core/governance/secure-sudo.js";

assert.equal(process.cwd(), "/home/fixture");
assert.equal(process.env.CIEL_PACKAGE_DIR, "/test/packages/coding-agent");
assert.notEqual(process.getuid(), 0);
const executor = new Executor();
const records = [];
const policy = new Governance({ getLeafId: () => null }, { mode: "build" }, (_, data) => records.push(data));
const ui = { select: async () => "approve" };
const tool = secureSudo(executor, policy, () => ui);
try {
	const ctx = { cwd: process.cwd(), isProjectTrusted: () => true };
	const result = await tool.execute("test", { executable: "/usr/bin/id", args: ["-u"] }, undefined, undefined, ctx);
	assert.ok(existsSync("asked"));
	assert.ok(!JSON.stringify({ result, records }).includes(readFileSync("password", "utf8").trim()));
	assert.equal(result.isError, false);
	assert.match(result.content[0].text, /^0\s+Exit code: 0$/);
	console.log("secure_sudo: local askpass authenticated id -u; no password in result or decisions.");
} finally {
	policy.close();
	executor.close();
}
