import { describe, expect, it } from "vitest";
import { fieldScrollDelta, keyboardFrame } from "../lib/keyboard";

describe("keyboard inset geometry", () => {
	it("adds no inset when no keyboard is present", () => {
		const frame = keyboardFrame({ layoutHeight: 844, visualHeight: 844 });
		expect(frame).toEqual({
			mode: "none",
			inset: 0,
			visibleTop: 0,
			visibleBottom: 844,
		});
	});

	it("uses visualViewport when it shrinks inside an unchanged layout viewport", () => {
		const frame = keyboardFrame({
			layoutHeight: 844,
			visualHeight: 520,
			visualOffsetTop: 0,
			baselineHeight: 844,
		});
		expect(frame.mode).toBe("visual");
		expect(frame.inset).toBe(324);
		expect(frame.visibleBottom).toBe(520);
	});

	it("adds no padding when the native side resizes the webview", () => {
		const frame = keyboardFrame({
			layoutHeight: 520,
			visualHeight: 520,
			baselineHeight: 844,
			keyboardRect: { top: 520, height: 0 },
		});
		expect(frame.mode).toBe("resize");
		expect(frame.inset).toBe(0);
		expect(frame.visibleBottom).toBe(520);
	});

	it("does not double-pad a resized webview that still reports a keyboard rect", () => {
		const frame = keyboardFrame({
			layoutHeight: 520,
			visualHeight: 520,
			baselineHeight: 844,
			keyboardRect: { top: 220, height: 300 },
		});
		expect(frame.mode).toBe("resize");
		expect(frame.inset).toBe(0);
	});

	it("uses the overlay keyboard rect when the visual viewport does not resize", () => {
		const frame = keyboardFrame({
			layoutHeight: 844,
			visualHeight: 844,
			baselineHeight: 844,
			keyboardRect: { top: 544, height: 300 },
		});
		expect(frame.mode).toBe("overlay");
		expect(frame.inset).toBe(300);
		expect(frame.visibleBottom).toBe(544);
	});

	it("falls back to the CSS keyboard inset and clamps it", () => {
		expect(
			keyboardFrame({
				layoutHeight: 844,
				visualHeight: 844,
				envInset: 280,
			}),
		).toMatchObject({ mode: "overlay", inset: 280, visibleBottom: 564 });
		expect(
			keyboardFrame({
				layoutHeight: 300,
				visualHeight: 300,
				envInset: 900,
			}).inset,
		).toBe(300);
	});
});

describe("focused field scroll math", () => {
	it("scrolls a field below the visible band up by the overflow plus margin", () => {
		expect(
			fieldScrollDelta(
				{ top: 700, bottom: 760, height: 60 },
				{ visibleTop: 0, visibleBottom: 600 },
				12,
			),
		).toBe(172);
	});

	it("scrolls a field above the visible band down and leaves covered fields alone", () => {
		expect(
			fieldScrollDelta(
				{ top: 4, bottom: 44, height: 40 },
				{ visibleTop: 100, visibleBottom: 600 },
				12,
			),
		).toBe(-108);
		expect(
			fieldScrollDelta(
				{ top: 120, bottom: 160, height: 40 },
				{ visibleTop: 0, visibleBottom: 600 },
				12,
			),
		).toBe(0);
	});

	it("aligns a tall field to the top when it cannot fit in the band", () => {
		expect(
			fieldScrollDelta(
				{ top: 500, bottom: 700, height: 200 },
				{ visibleTop: 0, visibleBottom: 180 },
				12,
			),
		).toBe(488);
	});
});
