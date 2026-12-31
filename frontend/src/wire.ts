/**
 * The gateway's transcript shapes, and the adapter that turns them into view blocks.
 *
 * Components never read wire JSON. The adapter is the one seam; recorded view frames in
 * testdata drive its tests, so wire drift fails here instead of in a component.
 */
import { stripAnsi } from "./lib/text";

/** The session document `GET /api/session` and the login routes answer with. */
export interface SessionInfo {
	setup: boolean;
	email: string;
	signedIn: boolean;
	verified: boolean;
}

/** The client label a session records; display metadata only, never authorization. */
export type SessionClient = "web" | "desktop" | "mobile";

/** One device session row: safe metadata, never the token hash. */
export interface SessionDevice {
	id: string;
	client: string;
	label: string;
	created: string;
	last_seen: string;
	expires_at: string;
	current: boolean;
}

/** The canonical device list answer, {"devices":[...]}. */
export interface SessionDevicesAnswer {
	devices: SessionDevice[];
}

/** One passkey in the account list: safe metadata only, never key material. */
export interface AccountPasskey {
	id: string;
	name?: string | undefined;
	created: string;
	rp_id: string;
}

/** The canonical passkey list answer, {"passkeys":[...]}. */
export interface AccountPasskeysAnswer {
	passkeys: AccountPasskey[];
}

/** Optional second credential when claiming, redeeming or adding a passkey. */
export interface PasskeyCredentialOptions {
	password?: string | undefined;
	passkeyName?: string | undefined;
}

/** The begin answer every passkey route shares: options plus a ceremony id when needed. */
export interface PasskeyBeginAnswer {
	ceremony?: string | undefined;
	publicKey: unknown;
}

export interface WireContentBlock {
	type: string;
	text?: string;
	thinking?: string;
	redacted?: boolean;
	id?: string;
	name?: string;
	arguments?: unknown;
	data?: string;
	mimeType?: string;
}

export interface WireUsage {
	input: number;
	output: number;
	cacheRead?: number | undefined;
	cacheWrite?: number | undefined;
	totalTokens?: number | undefined;
	cost?:
		| {
				input?: number | undefined;
				output?: number | undefined;
				cacheRead?: number | undefined;
				cacheWrite?: number | undefined;
				total?: number | undefined;
		  }
		| undefined;
}

export interface WireMessage {
	content: string | WireContentBlock[];
	timestamp?: number;
	stopReason?: string;
	errorMessage?: string;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	provider?: string;
	model?: string;
	usage?: WireUsage;
	diagnostics?: WireDiagnostic[];
}

export interface WireDiagnostic {
	severity?: string | undefined;
	message?: string | undefined;
	code?: string | undefined;
}

export interface WireAuthor {
	email: string;
	name?: string;
	speaker?: string;
}

export interface WireEntry {
	id: number;
	kind: string;
	model?: WireMessage[];
	data?: {
		text?: string;
		author?: WireAuthor;
		diagnostics?: WireDiagnostic[];
	};
}

export interface WireLiveTool {
	callId: string;
	name: string;
	output?: string;
	status?: string;
	diagnostics?: WireDiagnostic[];
}

export interface WireLive {
	generation?: { message?: WireMessage };
	tools?: WireLiveTool[];
	run?: { startedAt?: number; elapsedMs?: number };
}

export interface WireInboxItem {
	id: string;
	mode: string;
	content?: string | WireContentBlock[];
}

export interface WireUsageState {
	models: Record<string, WireUsage>;
	tools: Record<string, WireUsage>;
}

export interface WireSender {
	kind: string;
	name?: string | undefined;
	conversationId: string;
}

/**
 * A tool's secret request or its outcome. The value travels from the card to the gateway, never
 * here. "used" is a conversation-scoped status with no name, published when a one-time grant is
 * consumed or dropped. An event with no `action`/`oneTime`/`queued` means "request"/false/false.
 */
export interface WireSecretEvent {
	kind: "request" | "resolved" | "cancelled" | "used";
	requestId: string;
	conversationId?: string | undefined;
	/** The model's tool call that asked: where the transcript shows the card. */
	toolCallId?: string | undefined;
	/** "request" or "remove"; absent means "request". */
	action?: "request" | "remove" | undefined;
	name?: string | undefined;
	description?: string | undefined;
	hosts?: string[] | undefined;
	/** The backing entry's scope, for a request or a remove. */
	scope?: "global" | "workspace" | undefined;
	/** Set on a remove that drops a workspace override and reveals a global entry. */
	revealsGlobal?: boolean | undefined;
	/** A durable pending request persisted before the tool was acknowledged. */
	queued?: boolean | undefined;
	/** A one-time request or outcome: never stored, single-use. */
	oneTime?: boolean | undefined;
	/** Set on a one-time "resolved" event: a live single-use grant now exists. */
	active?: boolean | undefined;
	/** Set on a remove's "resolved" event. */
	removed?: boolean | undefined;
	substitution?: { headers: boolean; query: boolean; body: boolean } | undefined;
	placeholder?: string | undefined;
	format?: string | undefined;
	existing?: boolean | undefined;
	restartRequired?: boolean | undefined;
	/** A one-time event never sets this. */
	restartKind?: "worker" | "sandbox" | "worker-sandbox" | undefined;
	reason?: string | undefined;
}

export interface WireView {
	entries?: WireEntry[];
	docs?: {
		"pi.live"?: WireLive;
		"pi.inbox"?: { items?: WireInboxItem[] };
		"pi.usage"?: WireUsageState;
	};
}

export type ToolStatus = "running" | "done" | "failed";

export type Block =
	| { kind: "text"; id: string; text: string; live?: boolean }
	| { kind: "thinking"; id: string; text: string; live?: boolean }
	| {
			kind: "tool";
			id: string;
			callId?: string;
			name: string;
			args: string;
			status: ToolStatus;
			output: string;
			diagnostics?: WireDiagnostic[];
	  };

export interface UserImage {
	src: string;
	name: string;
	size?: string;
}

export interface UserSender {
	conversationId: string;
	kind: string;
	name?: string;
	title?: string;
}

export type EntryView =
	| {
			kind: "user";
			id: string;
			text: string;
			author?: string;
			images?: UserImage[];
			sender?: UserSender;
			pending?: boolean;
			queued?: boolean;
			action?: "steer" | "followUp";
	  }
	| { kind: "assistant"; id: string; blocks: Block[]; error?: string; live?: boolean }
	| { kind: "tool"; id: string; block: Extract<Block, { kind: "tool" }> }
	| { kind: "notice"; id: string; text: string }
	| { kind: "summary"; id: string; markdown: string };

/** One optimistic user message waiting for its committed entry. */
export interface PendingUserRecord {
	id: string;
	text: string;
	queued: boolean;
	baseline: readonly string[];
}

export function pendingUserEntry(pending: PendingUserRecord): Extract<EntryView, { kind: "user" }> {
	return {
		kind: "user",
		id: pending.id,
		text: pending.text,
		pending: true,
		...(pending.queued ? { queued: true } : {}),
	};
}

/**
 * Drop optimistic messages once a matching committed user entry lands. Entries that were
 * already present when the message was sent are ignored, and repeated identical messages
 * match oldest first so a second copy cannot swallow the first.
 */
export function prunePendingEntries<T extends PendingUserRecord>(
	pending: readonly T[],
	committed: readonly EntryView[],
): T[] {
	const remaining = [...pending];
	const claimed = new Set<string>();
	for (const entry of committed) {
		if (entry.kind !== "user" || claimed.has(entry.id)) continue;
		const index = remaining.findIndex(
			(item) => item.text === entry.text && !item.baseline.includes(entry.id),
		);
		if (index < 0) continue;
		claimed.add(entry.id);
		remaining.splice(index, 1);
	}
	return remaining;
}

function failureOfMessage(message: WireMessage | undefined): string | undefined {
	if (message === undefined) return undefined;
	if (message.stopReason !== "error" && message.stopReason !== "aborted") return undefined;
	const detail =
		message.errorMessage ??
		(message.stopReason === "aborted" ? "aborted" : "the model call failed");
	return message.provider !== undefined && message.model !== undefined
		? `${message.provider}/${message.model}: ${detail}`
		: detail;
}

/**
 * The reasoning the provider shared, if any. Thinking blocks ride inside the message content
 * beside the text. A fully redacted block still renders — as the fact of hiding — because
 * silence about silence reads as nothing happening.
 */
function thinkingOf(messages: readonly WireMessage[]): string | undefined {
	const parts: string[] = [];
	let redacted = false;
	for (const message of messages) {
		for (const block of blocksOf(message)) {
			if (block.type !== "thinking") continue;
			if (typeof block.thinking === "string" && block.thinking.trim() !== "") {
				parts.push(block.thinking);
			} else if (block.redacted === true) {
				redacted = true;
			}
		}
	}
	if (parts.length > 0) return parts.join("\n");
	if (redacted) return "Hidden by safety filters.";
	return undefined;
}

function liveThinkingOf(message: WireMessage): string | undefined {
	return thinkingOf([message]);
}

/**
 * The note inside a compaction entry, without its wrapper. The harness stores the
 * summary as model text around a `<summary>` block; anything else is not a note
 * this card can show, so the transcript falls back to the bare line.
 */
export function summaryOf(
	messages: { content?: WireMessage["content"] | undefined }[],
): string | undefined {
	const text = messages.map((message) => textOf(message.content)).join("\n");
	const start = text.indexOf("<summary>");
	const end = text.indexOf("</summary>");
	if (start === -1 || end === -1 || end <= start) return undefined;
	const note = text.slice(start + "<summary>".length, end).trim();
	return note === "" ? undefined : note;
}

function textOf(content: WireMessage["content"] | undefined): string {
	if (content === undefined) return "";
	if (typeof content === "string") return content;
	return content
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("\n");
}

function blocksOf(message: WireMessage | undefined): WireContentBlock[] {
	if (message === undefined || typeof message.content === "string") return [];
	return message.content;
}

const SAFE_IMAGE_MIMES = new Set([
	"image/jpeg",
	"image/png",
	"image/gif",
	"image/webp",
	"image/x-icon",
]);

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "ico"]);

function isSafeImageMime(mime: unknown): mime is string {
	return typeof mime === "string" && SAFE_IMAGE_MIMES.has(mime.trim().toLowerCase());
}

function hasImageExtension(name: string): boolean {
	const dot = name.lastIndexOf(".");
	if (dot < 0) return false;
	return IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export interface AttachedCaption {
	name: string;
	size: string;
}

/** Parse one `Attached: <name> (<size>)` line, the worker's transcript caption. */
export function parseAttachedLine(line: string): AttachedCaption | undefined {
	const match = /^Attached:\s+(.+?)\s+\(([^)]+)\)\s*$/.exec(line.trim());
	if (match === null) return undefined;
	const name = (match[1] ?? "").trim();
	const size = (match[2] ?? "").trim();
	if (name === "" || size === "") return undefined;
	return { name, size };
}

/** Data URLs only for the raster types providers accept. Other image blocks are refused. */
export function userImageFromBlock(block: WireContentBlock): UserImage | undefined {
	if (block.type !== "image") return undefined;
	if (typeof block.data !== "string" || block.data.trim() === "") return undefined;
	if (!isSafeImageMime(block.mimeType)) return undefined;
	const mime = block.mimeType.trim().toLowerCase();
	return {
		src: `data:${mime};base64,${block.data.trim()}`,
		name: "image",
	};
}

export interface UserContent {
	text: string;
	images: UserImage[];
}

/**
 * Split a user message into visible text and image thumbnails. Captions pair with image blocks
 * in order from image `Attached:` lines; matched lines leave the visible text, other lines stay.
 */
export function userContentOf(messages: readonly WireMessage[]): UserContent {
	const rawText = messages
		.map((message) => textOf(message.content))
		.join("\n")
		.trim();
	const images: UserImage[] = [];
	for (const message of messages) {
		for (const block of blocksOf(message)) {
			const image = userImageFromBlock(block);
			if (image !== undefined) images.push({ ...image });
		}
	}
	if (images.length === 0) return { text: rawText, images };
	const lines = rawText === "" ? [] : rawText.split("\n");
	const imageLineIndexes: number[] = [];
	const captions: (AttachedCaption | undefined)[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const caption = parseAttachedLine(lines[index] ?? "");
		if (caption === undefined || !hasImageExtension(caption.name)) continue;
		imageLineIndexes.push(index);
		captions.push(caption);
	}
	const removed = new Set<number>();
	for (let index = 0; index < images.length; index += 1) {
		const caption = captions[index];
		const image = images[index];
		if (image === undefined) continue;
		if (caption !== undefined) {
			image.name = caption.name;
			image.size = caption.size;
			const lineIndex = imageLineIndexes[index];
			if (lineIndex !== undefined) removed.add(lineIndex);
		}
	}
	const visible = lines
		.filter((_, index) => !removed.has(index))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { text: visible, images };
}

export function toUserSender(
	sender: WireSender,
	conversations: readonly { id: string; title: string }[] = [],
): UserSender {
	const title = conversations.find((item) => item.id === sender.conversationId)?.title;
	return {
		conversationId: sender.conversationId,
		kind: sender.kind,
		...(sender.name === undefined || sender.name === "" ? {} : { name: sender.name }),
		...(title === undefined || title === "" ? {} : { title }),
	};
}

export function diagnosticsOf(value: unknown): WireDiagnostic[] {
	if (!Array.isArray(value)) return [];
	const out: WireDiagnostic[] = [];
	for (const item of value) {
		if (item === null || typeof item !== "object") continue;
		const record = item as Record<string, unknown>;
		const diagnostic: WireDiagnostic = {};
		if (typeof record.severity === "string") diagnostic.severity = record.severity;
		if (typeof record.message === "string") diagnostic.message = record.message;
		if (typeof record.code === "string") diagnostic.code = record.code;
		out.push(diagnostic);
	}
	return out;
}

export function errorDiagnosticCount(diagnostics: readonly WireDiagnostic[] | undefined): number {
	return (diagnostics ?? []).filter((diagnostic) => diagnostic.severity === "error").length;
}

/** How many output lines a settled tool shows before the reader expands it. */
export const TOOL_FOLD_LINES = 4;

export interface ToolFold {
	lines: string[];
	visible: string[];
	foldable: boolean;
	hidden: number;
}

export function toolFoldOf(output: string, status: ToolStatus, expanded = false): ToolFold {
	const lines = output === "" ? [] : output.split("\n");
	const foldable = status === "done" && lines.length > TOOL_FOLD_LINES;
	const hidden = foldable ? lines.length - TOOL_FOLD_LINES : 0;
	const visible = foldable && !expanded ? lines.slice(0, TOOL_FOLD_LINES) : lines;
	return { lines, visible, foldable, hidden };
}

function argsText(id: string, argumentsValue: unknown): string {
	if (typeof argumentsValue === "string") return argumentsValue;
	if (argumentsValue !== null && typeof argumentsValue === "object") {
		const record = argumentsValue as Record<string, unknown>;
		if (typeof record.command === "string") return record.command;
		return Object.entries(record)
			.map(
				([key, value]) =>
					`${key} ${typeof value === "string" ? value : JSON.stringify(value)}`,
			)
			.join(" ");
	}
	void id;
	return "";
}

/** Tool calls live on assistant messages; results name the call they answer. */
function collectCalls(entries: WireEntry[]): Map<string, { name: string; args: string }> {
	const calls = new Map<string, { name: string; args: string }>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			for (const block of blocksOf(message)) {
				if (block.type === "toolCall" && typeof block.id === "string") {
					calls.set(block.id, {
						name: block.name ?? "tool",
						args: argsText(block.id, block.arguments),
					});
				}
			}
		}
	}
	return calls;
}

function secretRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

/** Read a secret frame's event, whether the bridge handed over the inner event or the frame. */
export function parseSecretEvent(raw: unknown): WireSecretEvent | undefined {
	const outer = secretRecord(raw);
	if (outer === undefined) return undefined;
	const record =
		outer.secret !== undefined && secretRecord(outer.secret) !== undefined
			? secretRecord(outer.secret)
			: outer;
	if (record === undefined) return undefined;
	const kind = record.kind;
	if (kind !== "request" && kind !== "resolved" && kind !== "cancelled" && kind !== "used")
		return undefined;
	const requestId = typeof record.requestId === "string" ? record.requestId : "";
	if (requestId === "") return undefined;
	const text = (value: unknown): string | undefined =>
		typeof value === "string" && value !== "" ? value : undefined;
	const hosts = Array.isArray(record.hosts)
		? record.hosts.filter((item): item is string => typeof item === "string" && item !== "")
		: undefined;
	const scope =
		record.scope === "workspace" || record.scope === "global" ? record.scope : undefined;
	const action =
		record.action === "request" || record.action === "remove" ? record.action : undefined;
	const substitutionRecord = secretRecord(record.substitution);
	const substitution =
		substitutionRecord === undefined
			? undefined
			: {
					headers: substitutionRecord.headers === true,
					query: substitutionRecord.query === true,
					body: substitutionRecord.body === true,
				};
	const restartKind =
		record.restartKind === "worker" ||
		record.restartKind === "sandbox" ||
		record.restartKind === "worker-sandbox"
			? record.restartKind
			: undefined;
	return {
		kind,
		requestId,
		...(text(record.conversationId) === undefined
			? {}
			: { conversationId: text(record.conversationId) }),
		...(text(record.toolCallId) === undefined ? {} : { toolCallId: text(record.toolCallId) }),
		...(action === undefined ? {} : { action }),
		...(text(record.name) === undefined ? {} : { name: text(record.name) }),
		...(text(record.description) === undefined
			? {}
			: { description: text(record.description) }),
		...(hosts === undefined || hosts.length === 0 ? {} : { hosts }),
		...(scope === undefined ? {} : { scope }),
		...(typeof record.revealsGlobal === "boolean"
			? { revealsGlobal: record.revealsGlobal }
			: {}),
		...(typeof record.queued === "boolean" ? { queued: record.queued } : {}),
		...(typeof record.oneTime === "boolean" ? { oneTime: record.oneTime } : {}),
		...(typeof record.active === "boolean" ? { active: record.active } : {}),
		...(typeof record.removed === "boolean" ? { removed: record.removed } : {}),
		...(substitution === undefined ? {} : { substitution }),
		...(text(record.placeholder) === undefined
			? {}
			: { placeholder: text(record.placeholder) }),
		...(text(record.format) === undefined ? {} : { format: text(record.format) }),
		...(typeof record.existing === "boolean" ? { existing: record.existing } : {}),
		...(typeof record.restartRequired === "boolean"
			? { restartRequired: record.restartRequired }
			: {}),
		...(restartKind === undefined ? {} : { restartKind }),
		...(text(record.reason) === undefined ? {} : { reason: text(record.reason) }),
	};
}

export interface TranscriptOptions {
	running?: boolean;
	senders?: Record<string, WireSender>;
	conversations?: readonly { id: string; title: string }[];
	/** How each landed message was sent, by entry id. The app claims it; the wire has no link. */
	marks?: Record<string, "steer" | "followUp"> | undefined;
}

export function toTranscript(
	view: WireView | undefined,
	options: TranscriptOptions = {},
): EntryView[] {
	const entries = view?.entries ?? [];
	const calls = collectCalls(entries);
	const out: EntryView[] = [];

	for (const entry of entries) {
		const id = String(entry.id);
		const messages = entry.model ?? [];
		const first = messages[0];

		switch (entry.kind) {
			case "pi.user":
			case "acornd.message": {
				const content = userContentOf(messages);
				const rawSender = options.senders?.[id];
				const sender =
					rawSender === undefined
						? undefined
						: toUserSender(rawSender, options.conversations);
				const text =
					sender === undefined
						? content.text
						: content.text
								.replace(/^\[from (conversation [^\]]+|subagent [^\]]+)\]\s*/, "")
								.trim();
				if (text === "" && content.images.length === 0) break;
				const action = options.marks?.[id];
				out.push({
					kind: "user",
					id,
					text,
					...(content.images.length === 0 ? {} : { images: content.images }),
					...(sender === undefined ? {} : { sender }),
					...(entry.data?.author?.name === undefined
						? {}
						: { author: entry.data.author.name }),
					...(action === undefined ? {} : { action }),
				});
				break;
			}
			case "pi.assistant": {
				const blocks: Block[] = [];
				const message = first;
				const thinking = thinkingOf(messages);
				if (thinking !== undefined) {
					blocks.push({ kind: "thinking", id: `${id}-thinking`, text: thinking });
				}
				const markdown = messages
					.map((m) => textOf(m.content))
					.join("\n")
					.trim();
				if (markdown !== "") {
					blocks.push({ kind: "text", id: `${id}-text`, text: markdown });
				}
				const error =
					message?.stopReason === "error" && message.errorMessage !== undefined
						? message.errorMessage
						: undefined;
				if (blocks.length > 0 || error !== undefined) {
					out.push({
						kind: "assistant",
						id,
						blocks,
						...(error === undefined ? {} : { error }),
					});
				}
				break;
			}
			case "pi.tool-result": {
				const call =
					first?.toolCallId === undefined ? undefined : calls.get(first.toolCallId);
				const diagnostics = diagnosticsOf(entry.data?.diagnostics ?? first?.diagnostics);
				const failed = first?.isError === true || errorDiagnosticCount(diagnostics) > 0;
				const block: Extract<Block, { kind: "tool" }> = {
					kind: "tool",
					id,
					...(first?.toolCallId === undefined ? {} : { callId: first.toolCallId }),
					name: first?.toolName ?? call?.name ?? "tool",
					args: call?.args ?? "",
					status: failed ? "failed" : "done",
					output: stripAnsi(textOf(first?.content)),
					...(diagnostics.length === 0 ? {} : { diagnostics }),
				};
				out.push({ kind: "tool", id, block });
				break;
			}
			case "acornd.notice": {
				const text = (entry.data?.text ?? "").trim();
				if (text !== "") out.push({ kind: "notice", id, text });
				break;
			}
			case "pi.compaction": {
				const markdown = summaryOf(messages);
				if (markdown === undefined)
					out.push({ kind: "notice", id, text: "context compacted" });
				else out.push({ kind: "summary", id, markdown });
				break;
			}
			case "pi.reset":
				out.push({ kind: "notice", id, text: "context reset" });
				break;
			default:
				break;
		}
	}

	const live = view?.docs?.["pi.live"];
	const running = options.running ?? true;
	const settled = new Set(
		entries
			.filter((entry) => entry.kind === "pi.tool-result")
			.map((entry) => entry.model?.[0]?.toolCallId)
			.filter((callId): callId is string => callId !== undefined),
	);
	const seenLiveTools = new Set<string>();
	for (const slot of live?.tools ?? []) {
		if (settled.has(slot.callId) || seenLiveTools.has(slot.callId)) continue;
		seenLiveTools.add(slot.callId);
		const call = calls.get(slot.callId);
		const diagnostics = diagnosticsOf(slot.diagnostics);
		const failed = errorDiagnosticCount(diagnostics) > 0 || slot.status === "failed";
		const status: ToolStatus = failed
			? "failed"
			: slot.status === "done" || !running
				? "done"
				: "running";
		out.push({
			kind: "tool",
			id: `live-${slot.callId}`,
			block: {
				kind: "tool",
				id: `live-${slot.callId}`,
				callId: slot.callId,
				name: slot.name,
				args: call?.args ?? "",
				status,
				output: stripAnsi(slot.output ?? ""),
				...(diagnostics.length === 0 ? {} : { diagnostics }),
			},
		});
	}

	const streaming = live?.generation?.message;
	if (streaming !== undefined) {
		const blocks: Block[] = [];
		const thinking = liveThinkingOf(streaming);
		if (thinking !== undefined) {
			blocks.push({
				kind: "thinking",
				id: "live-thinking",
				text: thinking,
				...(running ? { live: true } : {}),
			});
		}
		const markdown = textOf(streaming.content).trim();
		if (markdown !== "") {
			blocks.push({
				kind: "text",
				id: "live-text",
				text: markdown,
				...(running ? { live: true } : {}),
			});
		}
		const failure = failureOfMessage(streaming);
		if (blocks.length > 0 || failure !== undefined) {
			out.push({
				kind: "assistant",
				id: "live",
				blocks,
				...(failure === undefined ? {} : { error: failure }),
				...(running ? { live: true } : {}),
			});
		}
	}

	return out;
}
