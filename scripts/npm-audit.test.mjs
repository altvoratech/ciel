import assert from "node:assert/strict";
import test from "node:test";
import { reviewAdvisories } from "./npm-audit.mjs";

const advisory = { name: "x", severity: "moderate", title: "t", range: "<2", url: "https://github.com/advisories/GHSA-1" };
const report = (...via) => ({ vulnerabilities: { x: { via } } });
const accepted = { "GHSA-1": { package: "x", reason: "not reachable", expires: "2027-01-20" } };
const names = (result) => result.failures.map((via) => via.name);

test("an advisory blocks unless it is accepted for that package", () => {
	assert.deepEqual(names(reviewAdvisories(report(advisory), {}, "2026-12-21")), ["x"]);
	assert.deepEqual(names(reviewAdvisories(report(advisory), accepted, "2026-12-21")), []);
	assert.deepEqual(names(reviewAdvisories(report({ ...advisory, name: "y" }), accepted, "2026-12-21")), ["y"]);
	assert.deepEqual(names(reviewAdvisories(report({ ...advisory, severity: "low" }, "y"), {}, "2026-12-21")), []);
});

test("an acceptance counts up to its last day, and one without a valid date never does", () => {
	assert.deepEqual(names(reviewAdvisories(report(advisory), accepted, "2027-01-20")), []);
	assert.deepEqual(names(reviewAdvisories(report(advisory), accepted, "2027-01-21")), ["x"]);
	for (const expires of [undefined, "never"]) {
		const entry = { "GHSA-1": { ...accepted["GHSA-1"], expires } };
		assert.deepEqual(names(reviewAdvisories(report(advisory), entry, "2026-12-21")), ["x"]);
	}
});

test("an acceptance that matches nothing is reported for removal", () => {
	assert.deepEqual(reviewAdvisories(report(), accepted, "2026-12-21").unused, ["GHSA-1"]);
	assert.deepEqual(reviewAdvisories(report(advisory), accepted, "2027-01-21").unused, []);
});
