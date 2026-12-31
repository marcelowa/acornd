import { describe, expect, it } from "vitest";
import { anchorInFrame, placeAnchoredMenu } from "../lib/anchor";

describe("anchored contextual menus", () => {
	const viewport = { width: 390, height: 844 };

	it("opens below a button when there is room and aligns to the right edge", () => {
		const result = placeAnchoredMenu(
			{ left: 330, right: 374, top: 12, bottom: 52 },
			{ width: 236, height: 220 },
			viewport,
		);
		expect(result).toEqual({ left: 138, top: 58, placement: "below" });
	});

	it("flips above a button near the bottom edge", () => {
		const result = placeAnchoredMenu(
			{ left: 330, right: 374, top: 760, bottom: 800 },
			{ width: 236, height: 220 },
			viewport,
		);
		expect(result.placement).toBe("above");
		expect(result.top).toBe(534);
	});

	it("stays inside the viewport when neither side has room", () => {
		const result = placeAnchoredMenu(
			{ left: 10, right: 54, top: 300, bottom: 340 },
			{ width: 236, height: 600 },
			viewport,
		);
		expect(result.left).toBe(8);
		expect(result.top).toBeGreaterThanOrEqual(8);
		expect(result.top + 600).toBeLessThanOrEqual(viewport.height - 8);
	});

	it("maps a viewport anchor into a fixed containing frame", () => {
		expect(
			anchorInFrame(
				{ left: 840, right: 884, top: 150, bottom: 190 },
				{ left: 540, top: 110, width: 360, height: 780 },
			),
		).toEqual({ left: 300, right: 344, top: 40, bottom: 80 });
	});
});
