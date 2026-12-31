import {
	createCommandRegistry,
	type CommandRegistry,
	type CommandSpecInput,
} from "../../../commands";
import { pendingUserEntry, toTranscript, type EntryView, type WireEntry } from "../../../wire";
import { findTestId } from "../../../storybook/play";
import { cloneFixture, wireFixtures } from "../../../storybook/wireFixtures";

const TINY_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==";

const commandSpec: CommandSpecInput = {
	enabled: () => true,
	run: () => undefined,
};

/** A real command registry for component-level transcript stories. */
export function storyCommands(): CommandRegistry {
	return createCommandRegistry({
		"session.new": commandSpec,
		"session.select": commandSpec,
		"session.copy": commandSpec,
		"session.fork": commandSpec,
		"session.compact": commandSpec,
		"session.compact.confirm": commandSpec,
		"session.compact.cancel": commandSpec,
		"session.rename": commandSpec,
		"session.rename.commit": commandSpec,
		"session.hide": commandSpec,
		"session.stop": commandSpec,
		"composer.send": commandSpec,
		"composer.queue": commandSpec,
		"composer.steer": commandSpec,
		"composer.attach": commandSpec,
		"composer.upload": commandSpec,
		"composer.pick.model": commandSpec,
		"composer.pick.agent": commandSpec,
		"composer.pick.effort": commandSpec,
		"composer.pick.all": commandSpec,
		"composer.close.picker": commandSpec,
		"composer.set.model": commandSpec,
		"composer.set.agent": commandSpec,
		"composer.set.effort": commandSpec,
		"composer.reset.pins": commandSpec,
		"view.palette": commandSpec,
		"view.shortcuts": commandSpec,
		"view.inspector": commandSpec,
		"view.settings": commandSpec,
		"view.workspaces": commandSpec,
		"view.runs": commandSpec,
		"view.gateways": commandSpec,
		"gateway.connect": commandSpec,
		"app.theme.toggle": commandSpec,
	});
}

function fixtureEntry(id: number): WireEntry {
	const found = cloneFixture(wireFixtures.view.entries ?? []).find((entry) => entry.id === id);
	if (found === undefined) throw new Error(`fixture view has no entry ${id}`);
	return found;
}

/** The committed transcript from desktop/testdata/view.json, without its live tool slot. */
export function fixtureTranscript(): EntryView[] {
	return toTranscript({ entries: cloneFixture(wireFixtures.view.entries ?? []) });
}

export function plainUserTranscript(): EntryView[] {
	return toTranscript({ entries: [fixtureEntry(1)] });
}

export function pendingUserTranscript(queued: boolean): EntryView[] {
	return [
		pendingUserEntry({
			id: "pending-1",
			text: "Hello",
			queued,
			baseline: [],
		}),
	];
}

export function steeredUserTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [
				{
					id: 2,
					kind: "pi.user",
					model: [{ content: "wait, check the lock order" }],
				},
			],
		},
		{ marks: { "2": "steer" } },
	);
}

export function queuedUserTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [
				{
					id: 2,
					kind: "pi.user",
					model: [{ content: "then update the changelog" }],
				},
			],
		},
		{ marks: { "2": "followUp" } },
	);
}

export function senderTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [
				{
					id: 1,
					kind: "pi.user",
					model: [
						{
							content:
								"[from conversation c2] Check the wire tests after the hub fix.",
						},
					],
				},
			],
		},
		{
			senders: {
				"1": { conversationId: "c2", kind: "task", name: "reviewer" },
			},
			conversations: [{ id: "c2", title: "Fixture drift in wire tests" }],
		},
	);
}

export function roomAuthorTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 2,
				kind: "acornd.message",
				model: [{ content: "Run the migration on staging first." }],
				data: { author: { email: "sofia@example.com", name: "Sofia" } },
			},
		],
	});
}

export function attachmentOnlyTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "acornd.message",
				model: [{ content: "Attached: notes.md (3 B)" }],
			},
		],
	});
}

export function imageTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "acornd.message",
				model: [
					{
						content: [
							{
								type: "text",
								text: "The layout breaks at 900px. Two shots:\nAttached: photo.png (1.2 MB)\nAttached: notes.md (3 KB)\nAttached: screen.jpeg (210 KB)",
							},
							{ type: "image", data: TINY_PNG, mimeType: "image/png" },
							{ type: "image", data: TINY_PNG, mimeType: "image/svg+xml" },
							{ type: "image", data: TINY_PNG, mimeType: "image/jpeg" },
						],
					},
				],
			},
		],
	});
}

const FORMATTED_ASSISTANT_SOURCE = "**bold** text";

export function formattedAssistantTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "pi.assistant",
				model: [{ content: [{ type: "text", text: FORMATTED_ASSISTANT_SOURCE }] }],
			},
		],
	});
}

export function liveAssistantTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [],
			docs: {
				"pi.live": {
					generation: {
						message: {
							content: [{ type: "text", text: "**partial** reply" }],
						},
					},
				},
			},
		},
		{ running: true },
	);
}

export function liveReplyTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [],
			docs: {
				"pi.live": {
					generation: {
						message: {
							content: [
								{ type: "thinking", thinking: "checking output" },
								{ type: "text", text: "**partial** reply" },
							],
						},
					},
				},
			},
		},
		{ running: true },
	);
}

export function providerErrorTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "pi.assistant",
				model: [
					{
						content: [{ type: "text", text: "Assistant words" }],
						stopReason: "error",
						errorMessage: "provider failed",
					},
				],
			},
		],
	});
}

export function thinkingTranscript(): EntryView[] {
	return toTranscript({ entries: [fixtureEntry(2)] });
}

export function liveThinkingTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [],
			docs: {
				"pi.live": {
					generation: {
						message: {
							content: [{ type: "thinking", thinking: "checking output" }],
						},
					},
				},
			},
		},
		{ running: true },
	);
}

export function redactedThinkingTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "pi.assistant",
				model: [
					{
						content: [
							{ type: "thinking", redacted: true },
							{ type: "text", text: "reply" },
						],
					},
				],
			},
		],
	});
}

export function runningToolTranscript(): EntryView[] {
	return toTranscript(
		{
			entries: [],
			docs: {
				"pi.live": {
					tools: [
						{
							callId: "call-test-2",
							name: "go test",
							output: "=== RUN   TestHubCoalesce",
							status: "running",
						},
					],
				},
			},
		},
		{ running: true },
	);
}

const LONG_TOOL_OUTPUT = Array.from({ length: 8 }, (_, index) => `done line ${index + 1}`).join(
	"\n",
);

export function foldedToolTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 4,
				kind: "pi.assistant",
				model: [
					{
						content: [
							{
								type: "toolCall",
								id: "call-rg-1",
								name: "rg",
								arguments: {
									command: '-n "updateHub|coalesce" gateway/internal/control',
								},
							},
						],
					},
				],
			},
			{
				id: 5,
				kind: "pi.tool-result",
				model: [
					{
						content: LONG_TOOL_OUTPUT,
						toolCallId: "call-rg-1",
						toolName: "rg",
					},
				],
			},
		],
	});
}

const FAILED_TOOL_OUTPUT = Array.from({ length: 6 }, (_, index) => `fail line ${index + 1}`).join(
	"\n",
);

export function failedToolTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "pi.tool-result",
				model: [
					{
						content: FAILED_TOOL_OUTPUT,
						toolName: "go test",
						toolCallId: "call-test",
						isError: true,
					},
				],
				data: {
					diagnostics: [
						{ severity: "error", message: "one" },
						{ severity: "error", message: "two" },
						{ severity: "info", message: "note" },
					],
				},
			},
		],
	});
}

export function compactionNoticeTranscript(): EntryView[] {
	return toTranscript({ entries: [{ id: 1, kind: "pi.compaction" }] });
}

export function resetNoticeTranscript(): EntryView[] {
	return toTranscript({ entries: [{ id: 1, kind: "pi.reset" }] });
}

export function noticeTextTranscript(text: string): EntryView[] {
	return toTranscript({ entries: [{ id: 1, kind: "acornd.notice", data: { text } }] });
}

const SUMMARY_NOTE = [
	"## Work so far",
	"",
	"- The supervisor restarts the worker on exit; the restart itself is safe.",
	"- The bug is the death announced twice: the second races the first.",
	"",
	"## Open",
	"",
	"- Read the supervisor before touching anything.",
	"- Fix the announcement, not the recovery.",
	"",
	"## Next",
	"",
	"- Verify with the workerpool tests, then update the changelog.",
].join("\n");

export function summaryTranscript(): EntryView[] {
	return toTranscript({
		entries: [
			{
				id: 1,
				kind: "pi.compaction",
				model: [
					{
						content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${SUMMARY_NOTE}\n</summary>`,
					},
				],
			},
		],
	});
}

export function actionsTranscript(): EntryView[] {
	return toTranscript({ entries: [fixtureEntry(3)] });
}

export async function waitUntil(
	check: () => boolean,
	message: string,
	timeoutMs = 15000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 30);
		});
	}
	throw new Error(message);
}

export async function waitForTestIdText(testId: string, text: string): Promise<void> {
	await waitUntil(
		() => (findTestId(testId)?.textContent ?? "").includes(text),
		`data-testid="${testId}" did not show "${text}"`,
		5000,
	);
}

export async function clickSelector(selector: string): Promise<void> {
	await waitUntil(
		() => document.querySelector(selector) !== null,
		`${selector} did not appear`,
		5000,
	);
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`${selector} is not clickable`);
	element.click();
}

export async function waitForSelectorText(selector: string, text: string): Promise<void> {
	await waitUntil(
		() => (document.querySelector(selector)?.textContent ?? "").includes(text),
		`${selector} did not show "${text}"`,
		5000,
	);
}

export async function waitForSelectorPresence(selector: string): Promise<void> {
	await waitUntil(
		() => document.querySelector(selector) !== null,
		`${selector} did not appear`,
		5000,
	);
}

export async function waitForSelectorState(
	selector: string,
	state: string,
	timeoutMs = 15000,
): Promise<void> {
	await waitUntil(
		() => document.querySelector(selector)?.getAttribute("data-state") === state,
		`${selector} did not reach data-state="${state}"`,
		timeoutMs,
	);
}
