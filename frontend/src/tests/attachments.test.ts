import { describe, expect, it } from "vitest";
import { refuseAttachments } from "../lib/attachments";

describe("refuseAttachments", () => {
	it("lets a small batch through", () => {
		expect(refuseAttachments([], [{ size: 100 }])).toBeUndefined();
	});

	it("lets a file at the cap through", () => {
		expect(refuseAttachments([], [{ size: 100 * 1024 * 1024 }])).toBeUndefined();
	});

	it("refuses one big file", () => {
		expect(refuseAttachments([], [{ size: 100 * 1024 * 1024 + 1 }])).toBe(
			"one file carries 100 MB at most",
		);
	});

	it("refuses too many files", () => {
		const existing = Array.from({ length: 20 }, () => ({ size: 100 }));
		expect(refuseAttachments(existing, [{ size: 100 }])).toBe(
			"one message carries 20 files at most",
		);
	});

	it("allows a batch at the total cap", () => {
		expect(
			refuseAttachments([{ size: 400 * 1024 * 1024 }], [{ size: 100 * 1024 * 1024 }]),
		).toBeUndefined();
	});

	it("refuses too many bytes", () => {
		const existing = [{ size: 499 * 1024 * 1024 }];
		expect(refuseAttachments(existing, [{ size: 2 * 1024 * 1024 }])).toBe(
			"one message carries 500 MB of files at most",
		);
	});
});
