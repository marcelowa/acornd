import { describe, expect, it } from "vitest";
import {
	formatAttachmentSize,
	inboxItemsFromDocs,
	mergeQueuedRows,
	parseFrameData,
	parseWorkspaceState,
	pruneOptimisticQueued,
	type OptimisticQueuedRecord,
} from "../gatewayData";
import { deriveInspector } from "../inspector/inspectorData";
import {
	errorDiagnosticCount,
	parseAttachedLine,
	toolFoldOf,
	toTranscript,
	userContentOf,
	type WireMessage,
	type WireView,
} from "../wire";

const TINY_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==";

describe("attachment size formatting", () => {
	it("matches the worker's B, KB and MB rule", () => {
		expect(formatAttachmentSize(0)).toBe("0 B");
		expect(formatAttachmentSize(999)).toBe("999 B");
		expect(formatAttachmentSize(1000)).toBe("1 KB");
		expect(formatAttachmentSize(210000)).toBe("210 KB");
		expect(formatAttachmentSize(1200000)).toBe("1.2 MB");
	});
});

describe("inbox parsing and matching", () => {
	it("parses followUp and steer items, drops writes and empty content", () => {
		const frame = parseFrameData({
			type: "view",
			conversationId: "c1",
			value: {
				entries: [],
				docs: {
					"pi.inbox": {
						items: [
							{ id: "s1", mode: "followUp", content: "wait" },
							{ id: "s2", mode: "steer", content: [{ type: "text", text: "now" }] },
							{ id: "s3", mode: "write", content: "draft" },
							{ id: "s4", mode: "steer", content: "   " },
						],
					},
				},
			},
		});
		expect(inboxItemsFromDocs(frame.docs)).toEqual([
			{ id: "s1", mode: "followUp", text: "wait" },
			{ id: "s2", mode: "steer", text: "now" },
		]);
	});

	it("merges optimistic sends with server inbox items oldest-first", () => {
		const optimistic: OptimisticQueuedRecord[] = [
			{
				id: "p1",
				key: "ws\u0000c1",
				workspace: "ws",
				conversation: "c1",
				text: "same",
				mode: "followUp",
				baseline: [],
			},
			{
				id: "p2",
				key: "ws\u0000c1",
				workspace: "ws",
				conversation: "c1",
				text: "same",
				mode: "followUp",
				baseline: [],
			},
			{
				id: "p3",
				key: "ws\u0000c1",
				workspace: "ws",
				conversation: "c1",
				text: "new",
				mode: "steer",
				baseline: [],
			},
		];
		const server = [
			{ id: "u1", mode: "followUp" as const, text: "same" },
			{ id: "u2", mode: "followUp" as const, text: "same" },
		];
		const merged = mergeQueuedRows(server, optimistic);
		expect(merged.rows.map((row) => [row.submissionId ?? row.text, row.optimistic])).toEqual([
			["u1", false],
			["u2", false],
			["new", true],
		]);
		expect(merged.matchedOptimisticIds).toEqual(["p1", "p2"]);
		const partial = mergeQueuedRows([server[0]!], optimistic, []);
		expect(partial.rows.map((row) => row.key)).toEqual([
			"server-u1",
			"optimistic-p2",
			"optimistic-p3",
		]);
		expect(mergeQueuedRows(server, optimistic, ["u1"]).rows[0]?.submissionId).toBe("u2");
	});

	it("prunes optimistic rows when the entry lands or the inbox echoes", () => {
		const record: OptimisticQueuedRecord = {
			id: "p1",
			key: "ws\u0000c1",
			workspace: "ws",
			conversation: "c1",
			text: "hello",
			mode: "followUp",
			baseline: ["1"],
		};
		expect(
			pruneOptimisticQueued(
				[record],
				[],
				[
					{ kind: "user", id: "1", text: "hello" },
					{ kind: "user", id: "2", text: "hello" },
				],
			),
		).toEqual([]);
		expect(
			pruneOptimisticQueued([record], [{ id: "u1", mode: "followUp", text: "hello" }], []),
		).toEqual([]);
		expect(
			pruneOptimisticQueued([record], [{ id: "u1", mode: "steer", text: "hello" }], []),
		).toEqual([record]);
	});
});

describe("user images and pairing", () => {
	const image = (mimeType: string, data = TINY_PNG) => ({
		type: "image",
		mimeType,
		data,
	});

	it("pairs image captions in order and removes matched lines from text", () => {
		const messages: WireMessage[] = [
			{
				content: [
					{
						type: "text",
						text: "The layout breaks at 900px. Two shots:\nAttached: photo.png (1.2 MB)\nAttached: notes.md (3 KB)\nAttached: screen.jpeg (210 KB)",
					},
					image("image/png"),
					image("image/svg+xml"),
					image("image/jpeg"),
				],
			},
		];
		const content = userContentOf(messages);
		expect(content.images.map((item) => [item.name, item.size])).toEqual([
			["photo.png", "1.2 MB"],
			["screen.jpeg", "210 KB"],
		]);
		expect(content.images[0]?.src).toContain("data:image/png;base64,");
		expect(content.text).toBe(
			"The layout breaks at 900px. Two shots:\nAttached: notes.md (3 KB)",
		);
		expect(parseAttachedLine("Attached: shot.png (12 KB)")).toEqual({
			name: "shot.png",
			size: "12 KB",
		});
	});

	it("keeps image-only user bubbles and rejects unsafe mime types", () => {
		const only = userContentOf([{ content: [image("image/webp")] }]);
		expect(only.text).toBe("");
		expect(only.images).toHaveLength(1);
		expect(only.images[0]?.name).toBe("image");
		const refused = userContentOf([
			{ content: [{ type: "text", text: "x" }, image("image/svg+xml")] },
		]);
		expect(refused.images).toEqual([]);
		expect(refused.text).toBe("x");
	});

	it("builds user entries with images and maps senders to conversation titles", () => {
		const view: WireView = {
			entries: [
				{
					id: 1,
					kind: "acornd.message",
					model: [
						{
							content: [
								{ type: "text", text: "Look:\nAttached: shot.png (12 KB)" },
								image("image/png"),
							],
						},
					],
				},
				{
					id: 2,
					kind: "pi.user",
					model: [{ content: "[from conversation 9] Check the wire tests" }],
				},
			],
		};
		const entries = toTranscript(view, {
			senders: {
				"2": { conversationId: "9", name: "reviewer", kind: "task" },
			},
			conversations: [{ id: "9", title: "Fixture drift in wire tests" }],
		});
		const first = entries[0];
		if (first?.kind !== "user") throw new Error("missing user");
		expect(first.text).toBe("Look:");
		expect(first.images?.[0]).toMatchObject({ name: "shot.png", size: "12 KB" });
		const second = entries[1];
		if (second?.kind !== "user") throw new Error("missing sender");
		expect(second.text).toBe("Check the wire tests");
		expect(second.sender).toEqual({
			conversationId: "9",
			kind: "task",
			name: "reviewer",
			title: "Fixture drift in wire tests",
		});
	});
});

describe("tool diagnostics and folding", () => {
	const lines = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n");

	it("folds long settled output and keeps running or failed open", () => {
		expect(toolFoldOf(lines, "done")).toMatchObject({
			foldable: true,
			hidden: 4,
			visible: ["line 1", "line 2", "line 3", "line 4"],
		});
		expect(toolFoldOf(lines, "done", true).visible).toHaveLength(8);
		expect(toolFoldOf(lines, "running").foldable).toBe(false);
		expect(toolFoldOf(lines, "failed").foldable).toBe(false);
		expect(toolFoldOf("a\nb", "done").foldable).toBe(false);
	});

	it("counts only wire diagnostics, never output lines", () => {
		const view: WireView = {
			entries: [
				{
					id: 1,
					kind: "pi.tool-result",
					model: [
						{
							content: "--- FAIL: TestX",
							toolName: "go test",
							toolCallId: "call-1",
						},
					],
					data: {
						diagnostics: [
							{ severity: "error", message: "one" },
							{ severity: "info", message: "note" },
							{ severity: "error", message: "two" },
						],
					},
				},
			],
		};
		const entry = toTranscript(view)[0];
		if (entry?.kind !== "tool") throw new Error("missing tool");
		expect(entry.block.status).toBe("failed");
		expect(errorDiagnosticCount(entry.block.diagnostics)).toBe(2);
	});
});

describe("real inspector derivations", () => {
	it("reads only stored run, usage and session values", () => {
		const data = deriveInspector({
			run: {
				running: true,
				runStartedAt: Date.UTC(2026, 0, 2, 14, 2, 11),
				runElapsedMs: 134000,
				model: "sonnet-4.5",
				thinking: "medium",
				queued: 1,
				sandbox: {
					engine: "bwrap",
					version: "0.11",
					status: "ready",
					tools: true,
					isolated: true,
					problem: "",
					secretsCount: 0,
					secretsRestart: false,
					secretsProblem: "",
				},
				workerUp: true,
				workerPid: 4412,
			},
			usage: {
				tokens: 12300,
				cost: 0.42,
				usageDoc: {
					models: {
						"a/m": {
							input: 18000,
							output: 1400,
							cacheRead: 2000,
							totalTokens: 19400,
							cost: { total: 0.42 },
						},
					},
					tools: {},
				},
				entries: [
					{
						id: 2,
						kind: "pi.assistant",
						model: [
							{
								content: "hi",
								usage: { input: 82000, output: 1000, cacheRead: 0 },
							},
						],
					},
				],
				contextWindow: 200000,
			},
			session: {
				children: ["8", "9"],
				runsOk: 9,
				runsFailed: 1,
				filesTouched: 4,
				queued: 1,
			},
		});
		const run = Object.fromEntries(data.run.map((row) => [row.label, row.value]));
		expect(run).toMatchObject({
			state: "running",
			elapsed: "2m 14s",
			model: "sonnet-4.5",
			thinking: "medium",
			queued: "1",
			engine: "bwrap",
			sandbox: "ready",
			worker: "pid 4412",
		});
		expect(run.started).toMatch(/^\d{2}:\d{2}:\d{2}$/);
		const usage = Object.fromEntries(data.usage.map((row) => [row.label, row.value]));
		expect(usage).toMatchObject({
			input: "18k tok",
			output: "1.4k tok",
			tokens: "12.3k tok",
			cost: "$0.42",
			context: "82k / 200k",
		});
		expect(data.context?.percent).toBe(41);
		const session = Object.fromEntries(data.session.map((row) => [row.label, row.value]));
		expect(session).toEqual({
			runs: "9 ok · 1 failed",
			queued: "1",
			subagents: "2",
			"files touched": "4",
		});
	});

	it("omits unknown session rows and uses idle when not running", () => {
		const data = deriveInspector({
			run: { running: false, queued: 0 },
			usage: {},
			session: {},
		});
		expect(data.run).toEqual([
			{ label: "state", value: "idle", strong: true },
			{ label: "queued", value: "0" },
		]);
		expect(data.usage).toEqual([]);
		expect(data.session).toEqual([]);
	});
});

describe("state capabilities and sandbox parsing", () => {
	it("parses steer capability, sandbox, worker and conversation extras", () => {
		const parsed = parseWorkspaceState(
			{
				workspace: { name: "personal", title: "Personal" },
				conversations: [
					{
						id: "c1",
						title: "First",
						children: ["c2"],
						runsOk: 3,
						runsFailed: 1,
						filesTouched: 2,
					},
				],
				capabilities: { steer: false, subagents: true, sandbox: "bwrap" },
				sandbox: {
					engine: "bwrap",
					status: "ready",
					tools: true,
					isolated: true,
					secrets: [{ name: "TOKEN" }],
				},
				workerUp: false,
				workerError: "harness died",
				workerPid: 99,
			},
			"personal",
		);
		expect(parsed.capabilities).toEqual({
			steer: false,
			subagents: true,
			sandbox: "bwrap",
		});
		expect(parsed.sandbox).toMatchObject({
			engine: "bwrap",
			status: "ready",
			secretsCount: 1,
		});
		expect(parsed.workerUp).toBe(false);
		expect(parsed.workerError).toBe("harness died");
		expect(parsed.workerPid).toBe(99);
		expect(parsed.conversations[0]).toMatchObject({
			children: ["c2"],
			runsOk: 3,
			runsFailed: 1,
			filesTouched: 2,
		});
		expect(
			parseWorkspaceState({ workspace: { name: "personal" } }, "personal").capabilities.steer,
		).toBe(true);
	});

	it("parses senders and usage documents from frame data", () => {
		const frame = parseFrameData({
			type: "view",
			conversationId: "c1",
			acornd: {
				senders: {
					"4": { conversationId: "9", name: "reviewer", kind: "task" },
				},
			},
			value: {
				entries: [],
				docs: {
					"pi.usage": {
						models: {
							"a/m": { input: 10, output: 2, totalTokens: 12, cost: { total: 0.1 } },
						},
						tools: {},
					},
				},
			},
		});
		expect(frame.senders).toEqual({
			"4": { conversationId: "9", name: "reviewer", kind: "task" },
		});
		expect(frame.docs?.["pi.usage"]?.models["a/m"]?.totalTokens).toBe(12);
	});
});
