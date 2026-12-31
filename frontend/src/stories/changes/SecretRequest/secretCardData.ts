import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture } from "../../../storybook/fixtures";
import type { SecretCardRequest } from "./SecretCard";

export const github: SecretCardRequest = {
	requestId: "github",
	name: "GITHUB_TOKEN",
	description: "Read-only token for the release script",
	hosts: ["api.github.com"],
};

export const npm: SecretCardRequest = {
	requestId: "npm",
	name: "NPM_TOKEN",
	description: "Publish the CLI package",
	hosts: ["registry.npmjs.org"],
};

export const long: SecretCardRequest = {
	requestId: "long",
	name: "ANALYTICS_WAREHOUSE_READONLY_SERVICE_ACCOUNT_REFRESH_TOKEN_EU_WEST_1",
	description:
		"Read-only refresh token for the analytics warehouse service account, used by the nightly export to compare row counts between the staging and production datasets before the report is sent.",
	hosts: [
		"warehouse-readonly.eu-west-1.analytics.internal.example.com",
		"oauth2.googleapis.com",
		"*.bigquery.googleapis.com",
		"storage.googleapis.com",
	],
};

type Turn = { user: string } | { agent: string } | { ask: SecretCardRequest };

function entriesOf(turns: readonly Turn[]): unknown[] {
	const entries: unknown[] = [];
	const add = (kind: string, message: Record<string, unknown>): void => {
		entries.push({ id: entries.length + 1, kind, model: [message] });
	};
	for (const turn of turns) {
		if ("user" in turn) add("acornd.message", { content: turn.user });
		else if ("agent" in turn)
			add("pi.assistant", { content: [{ type: "text", text: turn.agent }] });
		else {
			const callId = `call-${turn.ask.requestId}`;
			add("pi.assistant", {
				content: [
					{
						type: "toolCall",
						id: callId,
						name: "secret",
						arguments: { action: "request", name: turn.ask.name },
					},
				],
			});
			add("pi.tool-result", {
				content: `Queued ${turn.ask.name} for the user.`,
				toolCallId: callId,
				toolName: "secret",
			});
		}
	}
	return entries;
}

const opening: Turn[] = [
	{ user: "Cut the release and publish the notes." },
	{ agent: "The release script reads the repository through the API, so it needs a token." },
];

export const asked: Turn[] = [
	...opening,
	{ ask: github },
	{ agent: "I will continue when GITHUB_TOKEN is saved." },
];

export const askedLong: Turn[] = [...opening, { ask: long }];

export const askedTwice: Turn[] = [
	...opening,
	{ ask: github },
	{ agent: "Publishing the package needs a second token." },
	{ ask: npm },
];

export const askedLongAgo: Turn[] = [
	...asked,
	...Array.from({ length: 5 }, (_, index): Turn[] => [
		{ user: `While that waits, check changelog section ${index + 1}.` },
		{
			agent: "Checked. The entries match the merged changes, the links resolve and the version heading is in the usual form.\n\nNothing in this section depends on the token.",
		},
	]).flat(),
];

export const answered = (outcome: "saved" | "cancelled"): Turn[] => [
	...opening,
	{ ask: github },
	{
		agent:
			outcome === "saved"
				? "The token is set. Running the release script now."
				: "I stopped before publishing, because the request was cancelled.",
	},
];

/** The console fixture with one conversation and the unanswered requests in State.pending. */
export function cardFixture(
	turns: readonly Turn[],
	requests: readonly SecretCardRequest[],
): FakeGatewayOptions {
	const base = consoleFixture();
	const state = cloneFixture(base.workspaceStates?.home) as Record<string, unknown>;
	delete state.draft;
	// The shared fixture is a subagent, which locks the composer's pickers.
	state.subagent = false;
	// A queued request ends the agent's turn, so nothing is running while it waits.
	for (const conversation of [
		state.conversation,
		...(state.conversations as unknown[]),
	] as Record<string, unknown>[]) {
		conversation.running = false;
	}
	state.pending = requests
		.filter((request) => request.outcome === undefined)
		.map((request) => ({
			requestId: request.requestId,
			conversationId: "7",
			action: "request",
			queued: true,
			name: request.name,
			description: request.description,
			hosts: request.hosts,
		}));
	const view = { ...cloneFixture(base.snapshot?.view), entries: entriesOf(turns), docs: {} };
	return {
		...base,
		workspaceStates: { home: state },
		entries: { "home/7": view.entries },
		snapshot: { version: "0.1.0-journey", view } as FakeGatewayOptions["snapshot"] & object,
	};
}
