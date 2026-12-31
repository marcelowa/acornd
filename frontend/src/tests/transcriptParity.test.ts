import { describe, expect, it } from "vitest";
import { claimLandedMarks, contextUsedOf } from "../gatewayData";
import { parseCommands } from "../slashData";
import { parseSecretEvent, toTranscript, type WireEntry, type WireView } from "../wire";
import { formatContext, formatTokens } from "../lib/format";
import frames from "../../../fixtures/wire/frames.json";

describe("transcript parity rules", () => {
	it("a compaction entry becomes a summary card with the note inside", () => {
		const view: WireView = {
			entries: [
				{
					id: 7,
					kind: "pi.compaction",
					model: [
						{
							content:
								"The conversation history before this point was compacted into the following summary:\n\n<summary>\nFixed the announcement.\n</summary>",
						},
					],
				},
			],
		};
		const [entry] = toTranscript(view);
		if (entry?.kind !== "summary") throw new Error("expected a summary card");
		expect(entry.markdown).toBe("Fixed the announcement.");
	});

	it("a compaction entry without a note falls back to the bare line", () => {
		const [entry] = toTranscript({ entries: [{ id: 7, kind: "pi.compaction" }] });
		expect(entry?.kind === "notice" ? entry.text : undefined).toBe("context compacted");
	});

	it("a committed redacted thinking block says it was hidden", () => {
		const view: WireView = {
			entries: [
				{
					id: 1,
					kind: "pi.assistant",
					model: [{ content: [{ type: "thinking", redacted: true }] }],
				},
			],
		};
		const [entry] = toTranscript(view);
		if (entry?.kind !== "assistant") throw new Error("expected an assistant");
		expect(entry.blocks[0]).toMatchObject({
			kind: "thinking",
			text: "Hidden by safety filters.",
		});
	});

	it("strips ANSI codes from committed and live tool output", () => {
		const view: WireView = {
			entries: [
				{
					id: 1,
					kind: "pi.tool-result",
					model: [
						{
							content: "\u001b[31mfailed\u001b[0m",
							toolName: "go test",
							toolCallId: "c1",
						},
					],
				},
			],
			docs: {
				"pi.live": {
					tools: [
						{
							callId: "c2",
							name: "bash",
							status: "running",
							output: "\u001b[32mrunning\u001b[0m",
						},
					],
				},
			},
		};
		const entries = toTranscript(view, { running: true });
		const tools = entries.filter((entry) => entry.kind === "tool");
		expect(tools.map((entry) => (entry.kind === "tool" ? entry.block.output : ""))).toEqual([
			"failed",
			"running",
		]);
	});

	it("a landed message keeps the mark it was sent with", () => {
		const view: WireView = {
			entries: [
				{ id: 7, kind: "pi.user", model: [{ content: "wait, check the lock order" }] },
			],
		};
		const entries = toTranscript(view, { marks: { "7": "steer" } });
		expect(entries[0]?.kind === "user" ? entries[0].action : undefined).toBe("steer");
	});

	it("claims a landed mark from inbox text once by entry id", () => {
		const sent = new Map<string, "steer" | "followUp">();
		const entries: WireEntry[] = [
			{ id: 1, kind: "acornd.message", model: [{ content: "hold on" }] },
			{ id: 2, kind: "acornd.message", model: [{ content: "hold on" }] },
		];
		const claims = claimLandedMarks(
			sent,
			{ "pi.inbox": { items: [{ id: "i1", mode: "steer", content: "hold on" }] } },
			entries,
		);
		expect(claims).toEqual({ "1": "steer" });
		expect(sent.size).toBe(0);
	});
});

describe("formatting, secrets, commands and context", () => {
	it("formats context with the old wording", () => {
		expect(formatTokens(82000)).toBe("82.0k tok");
		expect(formatTokens(200000)).toBe("200.0k tok");
		expect(formatContext(82000, 200000)).toBe("82.0k tok of 200.0k tok (41%)");
		expect(formatContext(900)).toBe("900 tok in");
	});

	it("reads secret request and outcome frames", () => {
		expect(
			parseSecretEvent({
				type: "secret",
				secret: {
					kind: "request",
					requestId: "s1",
					conversationId: "7",
					name: "TOKEN",
					hosts: ["github.com"],
					substitution: { headers: true, query: false, body: true },
					placeholder: "123456789",
					format: "9-digit ID number",
					existing: true,
					restartRequired: true,
					restartKind: "worker",
				},
			}),
		).toEqual({
			kind: "request",
			requestId: "s1",
			conversationId: "7",
			name: "TOKEN",
			hosts: ["github.com"],
			substitution: { headers: true, query: false, body: true },
			placeholder: "123456789",
			format: "9-digit ID number",
			existing: true,
			restartRequired: true,
			restartKind: "worker",
		});
		expect(parseSecretEvent({ kind: "resolved", requestId: "s1" })).toEqual({
			kind: "resolved",
			requestId: "s1",
		});
		expect(
			parseSecretEvent({ kind: "resolved", requestId: "s1", restartKind: "sandbox" }),
		).toEqual({
			kind: "resolved",
			requestId: "s1",
			restartKind: "sandbox",
		});
		expect(
			parseSecretEvent({ kind: "resolved", requestId: "s1", restartKind: "recreate" }),
		).toEqual({
			kind: "resolved",
			requestId: "s1",
		});
		expect(parseSecretEvent({ kind: "bogus", requestId: "s1" })).toBeUndefined();
	});

	it("parses the secret event fixture the gateway writes", () => {
		expect(parseSecretEvent(frames.secret_event)).toEqual({
			kind: "request",
			requestId: "s1",
			conversationId: "7",
			name: "TOKEN",
			description: "for gh",
			hosts: ["github.com"],
			scope: "workspace",
			substitution: { headers: true, query: false, body: true },
			placeholder: "ph_123",
			format: "9-digit ID number",
			existing: true,
			restartRequired: true,
			restartKind: "worker",
			reason: "declined",
		});
		// No action/oneTime/queued on the wire means "request"/false/false: an older event
		// still reads as the plain request it always was.
		expect(parseSecretEvent(frames.secret_event)).not.toHaveProperty("action");
		expect(parseSecretEvent(frames.secret_event)).not.toHaveProperty("oneTime");
		expect(parseSecretEvent(frames.secret_event)).not.toHaveProperty("queued");
	});

	it("parses a queued durable pending request fixture", () => {
		expect(parseSecretEvent(frames.secret_event_queued)).toEqual({
			kind: "request",
			requestId: "s2",
			toolCallId: "call_2",
			conversationId: "7",
			name: "TOKEN",
			description: "for gh",
			scope: "workspace",
			queued: true,
		});
	});

	it("parses a resolved one-time grant fixture, with no restart fields", () => {
		const event = parseSecretEvent(frames.secret_event_one_time_resolved);
		expect(event).toEqual({
			kind: "resolved",
			requestId: "s2",
			conversationId: "7",
			name: "TOKEN",
			hosts: ["github.com"],
			oneTime: true,
			active: true,
			substitution: { headers: true, query: false, body: true },
			placeholder: "ph_123",
			format: "9-digit ID number",
		});
		expect(event).not.toHaveProperty("restartRequired");
		expect(event).not.toHaveProperty("restartKind");
	});

	it("parses a used one-time grant fixture, conversation-scoped with no name", () => {
		expect(parseSecretEvent(frames.secret_event_used)).toEqual({
			kind: "used",
			requestId: "s2",
			conversationId: "7",
			oneTime: true,
		});
	});

	it("parses a resolved remove fixture, incl. worker-sandbox and revealsGlobal", () => {
		expect(parseSecretEvent(frames.secret_event_remove_resolved)).toEqual({
			kind: "resolved",
			requestId: "s3",
			conversationId: "7",
			action: "remove",
			name: "TOKEN",
			scope: "workspace",
			revealsGlobal: true,
			removed: true,
			restartRequired: true,
			restartKind: "worker-sandbox",
		});
	});

	it("parses a cancelled fixture", () => {
		expect(parseSecretEvent(frames.secret_event_cancelled)).toEqual({
			kind: "cancelled",
			requestId: "s4",
			conversationId: "7",
			reason: "the user cancelled",
		});
	});

	it("never carries expiry, TTL or task fields", () => {
		const serialized = JSON.stringify(frames);
		for (const field of ["expiresAt", '"ttl"', "ttlSeconds", "taskId", '"task"']) {
			expect(serialized.includes(field), `frames.json carries ${field}`).toBe(false);
		}
	});

	it("parses slash commands from the gateway", () => {
		expect(
			parseCommands({
				commands: [
					{
						name: "review",
						description: "Review diff",
						argumentHint: "[paths]",
						source: "workspace",
					},
					{ description: "missing name" },
				],
			}),
		).toEqual([
			{
				name: "review",
				description: "Review diff",
				argumentHint: "[paths]",
				source: "workspace",
			},
		]);
	});

	it("reads context tokens from the newest assistant usage", () => {
		expect(
			contextUsedOf(
				[
					{
						id: 1,
						kind: "pi.assistant",
						model: [{ content: "x", usage: { input: 10, output: 1 } }],
					},
					{
						id: 2,
						kind: "pi.assistant",
						model: [{ content: "y", usage: { input: 100, output: 2, cacheRead: 25 } }],
					},
				],
				undefined,
			),
		).toBe(125);
		expect(contextUsedOf([], undefined)).toBeUndefined();
	});
});
