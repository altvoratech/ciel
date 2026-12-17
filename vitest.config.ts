// The whole repository's vitest suites as one run: every package's config is a project, so one pool schedules all test
// files (no package waits for another to finish), longest first (`LongestFirst`). A new package's vitest config is added
// to `projects`. Use ./test.sh for a run isolated from the user profile.

import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { defineConfig } from "vitest/config";

/**
 * Orders the test files of every project together, the longest first by the last run's durations (files without one,
 * new or never run, first, larger files first): the run ends when its last file does, so the long ones must not start
 * last. Vitest's own sequencer orders by project first, which leaves a later project's long files to the end.
 */
class LongestFirst extends BaseSequencer {
	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		const { cache, config } = this.ctx;
		const ranked = files.map((spec) => {
			const key = `${spec.project.name}:${relative(config.root, spec.moduleId)}`;
			return {
				spec,
				duration: cache.getFileTestResults(key)?.duration,
				size: cache.getFileStats(key)?.size ?? 0,
			};
		});
		ranked.sort((a, b) => {
			if (a.duration !== undefined && b.duration !== undefined) return b.duration - a.duration;
			if (a.duration !== b.duration) return a.duration === undefined ? -1 : 1;
			return b.size - a.size;
		});
		return ranked.map(({ spec }) => spec);
	}
}

export default defineConfig({
	test: {
		sequence: { sequencer: LongestFirst },
		reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
		silent: "passed-only",
		maxWorkers: Math.max(2, Math.round(availableParallelism() * 0.75)),
		projects: [
			"packages/agent",
			"packages/ai",
			"packages/codemode",
			"packages/coding-agent",
			"packages/coding-agent/vitest.isolated.config.ts",
			"packages/env",
			"packages/mcp",
			"packages/schema",
			"packages/telemetry",
		],
	},
});
