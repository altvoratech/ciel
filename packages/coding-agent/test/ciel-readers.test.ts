import type * as ChildProcessModule from "node:child_process";
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { loadGoReaders } from "../src/core/tools/ciel-readers.ts";

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcessModule>()),
	execFileSync: vi.fn(),
}));

const history = { name: "ciel_history", description: "History", parameters: { type: "object" } };
const metrics = { ...history, name: "ciel_metrics" };

it.each([undefined, "0"])("does not invoke a reader when disabled (%s)", (value) => {
	vi.stubEnv("CIEL_GO_READERS", value);
	expect(loadGoReaders()).toEqual([]);
	expect(execFileSync).not.toHaveBeenCalled();
});

it.each([
	undefined,
	"{",
	"null",
	JSON.stringify([history]),
	JSON.stringify([history, history]),
	JSON.stringify([history, { ...metrics, name: "ciel_map" }]),
	JSON.stringify([history, { ...metrics, parameters: null }]),
])("rejects unavailable or malformed manifests atomically: %s", (output) => {
	vi.stubEnv("CIEL_GO_READERS", "1");
	const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	vi.mocked(execFileSync).mockImplementationOnce(() => {
		if (output === undefined) throw new Error("ENOENT");
		return output;
	});
	expect(loadGoReaders()).toEqual([]);
	expect(warning).toHaveBeenCalledWith(expect.stringContaining("ciel-readers --manifest"));
});

it("registers both readers from the checkout manifest", () => {
	vi.stubEnv("CIEL_GO_READERS", "1");
	vi.mocked(execFileSync).mockReturnValueOnce(JSON.stringify([history, metrics]));
	expect(loadGoReaders().map((tool) => tool.name)).toEqual([history.name, metrics.name]);
});
