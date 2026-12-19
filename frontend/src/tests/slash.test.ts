import { describe, expect, it } from "vitest";
import { SLASH_MAX_ROWS, stepSlashIndex } from "../composer/SlashMenu";

describe("slash navigation", () => {
	it("arrow steps wrap around the list", () => {
		expect(stepSlashIndex(0, 1, 3)).toBe(1);
		expect(stepSlashIndex(2, 1, 3)).toBe(0);
		expect(stepSlashIndex(0, -1, 3)).toBe(2);
	});

	it("an empty list stays at zero", () => {
		expect(stepSlashIndex(0, 1, 0)).toBe(0);
	});

	it("the menu caps its rows", () => {
		expect(SLASH_MAX_ROWS).toBe(8);
	});
});
