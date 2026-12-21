/**
 * Attachments: names that cannot escape, shapes the model understands, and
 * lines the transcript can show.
 */
import { describe, expect, test } from "bun:test";
import {
	attachmentCommands,
	attachmentFiles,
	attachmentLine,
	formatAttachmentSize,
	INLINE_TEXT_MAX_BYTES,
	kindName,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
	MAX_ATTACHMENTS_TOTAL_BYTES,
	partMime,
	shapeFor,
	safeName,
	storedName,
} from "../src/attachments.ts";
import { refusedSandbox, type SandboxClient } from "../src/sandbox.ts";
import type { WorkerContext } from "../src/worker.ts";

describe("safeName", () => {
	test("cuts folders", () => {
		expect(safeName("../../etc/passwd")).toBe("passwd");
	});

	test("falls back when nothing is left", () => {
		expect(safeName("..")).toBe("file");
		expect(safeName("")).toBe("file");
	});
});

describe("storedName", () => {
	test("keeps the id and the suffix", () => {
		expect(storedName("abc", "shot.PNG")).toBe("abc.png");
	});

	test("works with no suffix", () => {
		expect(storedName("abc", "README")).toBe("abc");
	});
});

describe("shapeFor", () => {
	test("images ride as parts", () => {
		expect(shapeFor("image/png", "shot.png")).toBe("image");
	});

	test("text rides inline", () => {
		expect(shapeFor("text/plain", "a.txt")).toBe("text");
		expect(shapeFor("application/octet-stream", "notes.md")).toBe("text");
	});

	test("the rest rides as a path", () => {
		expect(shapeFor("application/pdf", "doc.pdf")).toBe("path");
		expect(shapeFor("application/octet-stream", "blob")).toBe("path");
	});
});

describe("attachmentLine", () => {
	test("names the file with its size", () => {
		expect(attachmentLine({ id: "x", name: "shot.png", size: 12000, mime: "image/png" })).toBe(
			"Attached: shot.png (12 KB)",
		);
	});
});

describe("formatAttachmentSize", () => {
	test("says bytes as the screen does", () => {
		expect(formatAttachmentSize(512)).toBe("512 B");
		expect(formatAttachmentSize(10 * 1024 * 1024)).toBe("10.5 MB");
	});
});

describe("svg and unknown images", () => {
	test("svg rides as text, not an image part", () => {
		expect(shapeFor("image/svg+xml", "logo.svg")).toBe("text");
		expect(shapeFor("application/octet-stream", "logo.svg")).toBe("text");
	});

	test("a guessed photo still rides as a part", () => {
		expect(shapeFor("application/octet-stream", "shot.jpg")).toBe("image");
	});

	test("an unsupported raster rides as a path", () => {
		expect(shapeFor("image/tiff", "scan.tiff")).toBe("path");
	});

	test("the part carries a real mime, not octet-stream", () => {
		expect(partMime("application/octet-stream", "shot.jpg")).toBe("image/jpeg");
		expect(partMime("image/png", "shot.png")).toBe("image/png");
	});
});

describe("kindName", () => {
	test("names kinds the model can act on", () => {
		expect(kindName("application/pdf")).toBe("PDF document");
		expect(kindName("application/zip")).toBe("ZIP archive");
		expect(kindName("text/csv")).toBe("text file");
		expect(kindName("application/octet-stream")).toBe("file");
	});
});

describe("attachment caps", () => {
	test("carries 100 MB per file, 20 files and 500 MB per message", () => {
		expect(MAX_ATTACHMENT_BYTES).toBe(100 * 1024 * 1024);
		expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(20);
		expect(MAX_ATTACHMENTS_TOTAL_BYTES).toBe(500 * 1024 * 1024);
		expect(INLINE_TEXT_MAX_BYTES).toBe(100 * 1024);
	});

	test("refuses a claimed file over 100 MB without reading it", async () => {
		const commands = attachmentCommands({
			sandbox: refusedSandbox("the size check should refuse before the sandbox"),
			workspace: "/workspace",
		} as WorkerContext);
		await expect(
			commands.attachment({
				id: "c1",
				type: "attachment",
				name: "big.bin",
				mime: "application/octet-stream",
				size: MAX_ATTACHMENT_BYTES + 1,
				tempPath: "/tmp/never-read",
			}),
		).rejects.toThrow("one file carries 100 MB at most");
	});

	test("refuses a message over 500 MB of stored files", async () => {
		const id = (index: number): string =>
			`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
		const bytes = (size: number): Uint8Array => {
			const buffer = new Uint8Array(0);
			Object.defineProperty(buffer, "byteLength", { value: size });
			return buffer;
		};
		const sandbox: SandboxClient = {
			...refusedSandbox("unused"),
			read: async (path) => {
				const name = path.slice(path.lastIndexOf("/") + 1);
				return JSON.stringify({
					id: name.replace(/\.json$/, ""),
					name: "file.bin",
					size: 0,
					mime: "application/octet-stream",
				});
			},
			readBytes: async () => bytes(100 * 1024 * 1024),
		};
		const atCap = [id(1), id(2), id(3), id(4), id(5)];
		expect(await attachmentFiles(sandbox, "/workspace", atCap)).toHaveLength(5);
		const overCap = [id(1), id(2), id(3), id(4), id(5), id(6)];
		await expect(attachmentFiles(sandbox, "/workspace", overCap)).rejects.toThrow(
			"one message carries 500 MB of files at most",
		);
	});
});
