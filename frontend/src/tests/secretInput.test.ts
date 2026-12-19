import { describe, expect, it } from "vitest";
import { maskDecision, maskStyle } from "../components/SecretInput";

describe("maskStyle", () => {
	it("shows the value when it is revealed", () => {
		expect(maskStyle(false, true)).toBeUndefined();
		expect(maskStyle(false, false)).toBeUndefined();
	});

	it("asks the browser to mask the glyphs where it can", () => {
		expect(maskDecision(true, true)).toBe("native");
	});

	it("draws the mask itself where the browser cannot", () => {
		expect(maskDecision(true, false)).toBe("drawn");
		expect(maskDecision(false, false)).toBe("shown");
	});

	it("hides the text and keeps the caret visible where it cannot", () => {
		const style = maskStyle(true, false);
		expect(style?.color).toBe("transparent");
		expect(style?.caretColor).toBe("var(--foreground)");
	});
});
