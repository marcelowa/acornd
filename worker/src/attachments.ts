import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";
import type { SandboxClient } from "./sandbox.ts";
import type { CommandTable, WorkerContext } from "./worker.ts";
/**
 * Attachments: files riding with a message, stored where the sandbox reads
 * them and the host cannot — the workspace's hidden folder, never a host
 * path. The caps, names, and shapes come first; the bytes, which go through
 * the sandbox, are at the end.
 */

/** One file may be this big; the gateway's upload limit fits it with margin. */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
/** One message may carry this many files and this many bytes in total. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;
export const MAX_ATTACHMENTS_TOTAL_BYTES = 500 * 1024 * 1024;
/** A text file past this rides as a path, not inline: the context is not storage. */
export const INLINE_TEXT_MAX_BYTES = 100 * 1024;

export const ATTACHMENTS_DIR = ".attachments";

export interface AttachmentMeta {
	id: string;
	name: string;
	size: number;
	mime: string;
}

export type AttachmentShape = "image" | "text" | "path";

const TEXT_EXTENSIONS = new Set([
	"txt",
	"md",
	"markdown",
	"json",
	"csv",
	"tsv",
	"log",
	"yaml",
	"yml",
	"toml",
	"xml",
	"html",
	"css",
	"js",
	"mjs",
	"cjs",
	"ts",
	"tsx",
	"jsx",
	"go",
	"py",
	"rb",
	"rs",
	"java",
	"c",
	"h",
	"cpp",
	"hpp",
	"sh",
	"sql",
	"proto",
	"diff",
	"patch",
]);

/** The client's name, cut to a base name: no folders, no empties, no novels. */
export function safeName(name: string): string {
	const base = name.split(/[\\/]/).pop()?.trim() ?? "";
	if (base === "" || base === "." || base === "..") return "file";
	return base.slice(0, 100);
}

function extensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	if (dot === -1) return "";
	return name
		.slice(dot + 1)
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");
}

/** The stored file: the id, so names cannot collide or escape; the suffix, so types survive. */
export function storedName(id: string, name: string): string {
	const ext = extensionOf(name);
	return ext === "" ? id : `${id}.${ext}`;
}

/** Metadata ride-along, read back when the message is sent. */
export function metaName(id: string): string {
	return `${id}.json`;
}

/** Bytes as the transcript says them: 12 KB, not 12000. */
export function formatAttachmentSize(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
	return `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;
}

/**
 * Image parts the providers take: JPEG, PNG, GIF, WebP, and ICO. Anything
 * else image-shaped rides another way — SVG is text, the rest is a path.
 */
const IMAGE_PART_MIMES = new Set([
	"image/jpeg",
	"image/png",
	"image/gif",
	"image/webp",
	"image/x-icon",
	"image/vnd.microsoft.icon",
]);

const IMAGE_PART_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "ico"]);

const EXTENSION_MIME: Record<string, string> = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	gif: "image/gif",
	webp: "image/webp",
	ico: "image/x-icon",
	svg: "image/svg+xml",
};

/**
 * The mime the image part carries: the stored one, unless it says nothing,
 * when the suffix speaks instead. A part stamped octet-stream refuses.
 */
export function partMime(mime: string, name: string): string {
	if (IMAGE_PART_MIMES.has(mime)) return mime;
	return EXTENSION_MIME[extensionOf(name)] ?? mime;
}

/**
 * How the model gets the file: images as provider image parts, small text
 * inline, everything else as a sandbox path its tools can read. The suffix
 * decides when the mime says nothing useful.
 */
export function shapeFor(mime: string, name: string): AttachmentShape {
	const ext = extensionOf(name);
	if (mime === "image/svg+xml" || ext === "svg") return "text";
	if (IMAGE_PART_MIMES.has(mime)) return "image";
	if ((mime === "" || mime === "application/octet-stream") && IMAGE_PART_EXTENSIONS.has(ext))
		return "image";
	if (mime.startsWith("text/")) return "text";
	if (TEXT_EXTENSIONS.has(ext)) return "text";
	return "path";
}

/** One transcript line per file, so a sent message shows what rode with it. */
export function attachmentLine(meta: AttachmentMeta): string {
	return `Attached: ${meta.name} (${formatAttachmentSize(meta.size)})`;
}

/** What the file is, in words the model can act on: kind, size, and place. */
const KIND_NAMES: Record<string, string> = {
	"application/pdf": "PDF document",
	"application/zip": "ZIP archive",
	"application/x-tar": "tar archive",
	"application/gzip": "gzip archive",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word document",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "spreadsheet",
	"application/msword": "Word document",
	"application/vnd.ms-excel": "spreadsheet",
};

export function kindName(mime: string): string {
	if (mime in KIND_NAMES) return KIND_NAMES[mime]!;
	if (mime.startsWith("text/")) return "text file";
	if (mime.startsWith("image/")) return "image";
	if (mime.startsWith("audio/")) return "audio file";
	if (mime.startsWith("video/")) return "video file";
	return "file";
}

/**
 * The content a prompt turns into. The text may be absent rather than empty: the gateway's command
 * carries it with omitempty, so a message that is only files arrives without one at all, and a
 * screenshot on its own is still a message. Reading it as undefined used to fail the whole send
 * with a TypeError instead of reaching the model.
 */
export function messageContent(
	text: string | undefined,
	files: readonly { meta: AttachmentMeta; bytes: Uint8Array }[],
): UserMessage["content"] {
	const words = text ?? "";
	if (files.length === 0) return words;
	const header = words.trim() === "" ? [] : [words, ""];
	const blocks: (TextContent | ImageContent)[] = [
		{
			type: "text",
			text: [
				...header,
				...files.map(({ meta }) => attachmentLine(meta)),
				...files.flatMap(({ meta }) =>
					shapeFor(meta.mime, meta.name) === "path"
						? [
								`${meta.name} is a ${kindName(meta.mime)} (${formatAttachmentSize(meta.size)}) at ${ATTACHMENTS_DIR}/${storedName(meta.id, meta.name)}.`,
							]
						: [],
				),
			].join("\n"),
		},
	];
	for (const { meta, bytes } of files) {
		const shape = shapeFor(meta.mime, meta.name);
		if (shape === "image") {
			blocks.push({
				type: "image",
				data: Buffer.from(bytes).toString("base64"),
				mimeType: partMime(meta.mime, meta.name),
			});
		} else if (shape === "text" && bytes.byteLength <= INLINE_TEXT_MAX_BYTES) {
			blocks.push({
				type: "text",
				text: `--- ${meta.name} ---\n${Buffer.from(bytes).toString("utf8")}`,
			});
		}
	}
	return blocks;
}

/**
 * The stored files for the ids riding with a message. Refuses rather than
 * skipping: a silently dropped file would answer a question never asked.
 */
export async function attachmentFiles(
	sandbox: SandboxClient,
	workspace: string,
	ids: readonly string[],
): Promise<{ meta: AttachmentMeta; bytes: Uint8Array }[]> {
	if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE) {
		throw new Error(`one message carries ${MAX_ATTACHMENTS_PER_MESSAGE} files at most`);
	}
	const dir = join(workspace, ATTACHMENTS_DIR);
	const found: { meta: AttachmentMeta; bytes: Uint8Array }[] = [];
	let total = 0;
	for (const id of ids) {
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
			throw new Error("an attachment id is bad; upload the file again");
		}
		const raw = await sandbox.read(join(dir, metaName(id))).catch(() => null);
		if (raw === null) throw new Error("an attachment is gone; upload it again");
		const meta = JSON.parse(raw) as AttachmentMeta;
		const bytes = await sandbox
			.readBytes(join(dir, storedName(meta.id, meta.name)))
			.catch(() => null);
		if (bytes === null) throw new Error("an attachment is gone; upload it again");
		total += bytes.byteLength;
		found.push({ meta: { ...meta, size: bytes.byteLength }, bytes });
	}
	if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
		throw new Error(
			`one message carries ${MAX_ATTACHMENTS_TOTAL_BYTES / (1024 * 1024)} MB of files at most`,
		);
	}
	return found;
}

export function attachmentCommands({
	sandbox,
	workspace,
}: WorkerContext): Pick<CommandTable, "attachment"> {
	return {
		attachment: async (command) => {
			// Bytes the gateway staged: the claimed size refuses fast, the read
			// size refuses for real. Stored under the workspace's hidden folder
			// with a generated name, answered with an id. The temp file stays
			// the gateway's to remove; this side only reads it.
			if (command.size > MAX_ATTACHMENT_BYTES) {
				throw new Error(
					`one file carries ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB at most`,
				);
			}
			const bytes = await readFile(command.tempPath).catch(() => {
				throw new Error("the upload did not land; send it again");
			});
			if (bytes.byteLength === 0) throw new Error("empty files carry nothing");
			if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
				throw new Error(
					`one file carries ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB at most`,
				);
			}
			const meta: AttachmentMeta = {
				id: crypto.randomUUID(),
				name: safeName(command.name),
				size: bytes.byteLength,
				mime: command.mime === "" ? "application/octet-stream" : command.mime,
			};
			const dir = join(workspace, ATTACHMENTS_DIR);
			await sandbox.mkdir(dir).catch(() => undefined);
			await sandbox.write(join(dir, storedName(meta.id, meta.name)), bytes);
			await sandbox.write(join(dir, metaName(meta.id)), JSON.stringify(meta));
			return { attachment: meta };
		},
	};
}
