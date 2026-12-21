// Runs `npm audit --omit=dev` and fails on advisories at or above the audit
// level, except for advisories that were reviewed and accepted below. Every
// accepted advisory must name the affected package, explain why it does not
// apply, and expire: after that date it blocks again. Remove an entry once a
// fixed version is installed; the script warns about entries that no longer match.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const auditLevel = "moderate";
const severities = ["info", "low", "moderate", "high", "critical"];

/** @type {Record<string, { package: string; reason: string; expires: string }>} */
const acceptedAdvisories = {};

/**
 * Splits the advisories of an `npm audit --json` report. `today` and `expires` are YYYY-MM-DD.
 * `accepted` and `unused` hold ids of `acceptances`; `failures` holds the advisories that block.
 */
export function reviewAdvisories(report, acceptances, today) {
	const minimumSeverity = severities.indexOf(auditLevel);
	const accepted = new Set();
	const matched = new Set();
	const failures = new Map();
	for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
		for (const via of vulnerability.via) {
			// String entries point at another vulnerable package, which is reported on its own.
			if (typeof via === "string") continue;
			const id = via.url?.split("/").pop() ?? String(via.source);
			const entry = acceptances[id];
			if (entry && entry.package === via.name) {
				matched.add(id);
				if (Date.parse(entry.expires) >= Date.parse(today)) {
					accepted.add(id);
					continue;
				}
			}
			if (severities.indexOf(via.severity) >= minimumSeverity) failures.set(`${id}:${via.name}`, via);
		}
	}
	return {
		accepted: [...accepted],
		unused: Object.keys(acceptances).filter((id) => !matched.has(id)),
		failures: [...failures.values()],
	};
}

function main() {
	const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	if (result.error) throw result.error;

	let report;
	try {
		report = JSON.parse(result.stdout);
	} catch {
		process.stderr.write(result.stderr);
		process.stderr.write(result.stdout);
		console.error("npm audit did not produce a JSON report.");
		process.exit(1);
	}
	if (report.error) {
		console.error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
		process.exit(1);
	}

	const today = new Date().toISOString().slice(0, 10);
	const { accepted, unused, failures } = reviewAdvisories(report, acceptedAdvisories, today);
	for (const id of accepted) {
		const entry = acceptedAdvisories[id];
		console.log(`Accepted ${id} (${entry.package}) until ${entry.expires}: ${entry.reason}`);
	}
	for (const id of unused) {
		console.log(`::warning::Accepted advisory ${id} no longer matches; remove it from scripts/npm-audit.mjs.`);
	}
	if (failures.length > 0) {
		console.error(`\nFound ${failures.length} unaccepted advisories at or above ${auditLevel}:`);
		for (const via of failures) console.error(`- ${via.name} ${via.range} [${via.severity}] ${via.title} ${via.url}`);
		process.exit(1);
	}
	console.log(`No unaccepted advisories at or above ${auditLevel}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
