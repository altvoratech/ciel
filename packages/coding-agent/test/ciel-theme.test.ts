import { describe, expect, it } from "vitest";
import { getAvailableThemes, getThemeByName } from "../src/modes/interactive/theme/theme.ts";

describe("Ciel theme", () => {
	it("ships the Ciel palette as a built-in theme", () => {
		expect(getAvailableThemes()).toContain("ciel");
		const theme = getThemeByName("ciel");
		expect(theme).toBeDefined();
		expect(theme?.name).toBe("ciel");
		expect(theme?.appearance).toBe("dark");
		expect(theme?.fg("accent", "x")).toContain("x");
	});
});
