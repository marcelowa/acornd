import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "../../../storybook/fixtures";
import { findTestId, waitFor, waitForTestId } from "../../../storybook/play";

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function cloneRecord(value: unknown): Record<string, unknown> {
	return cloneFixture(recordOf(value));
}

export interface SecretFixtureOptions {
	substitutes?: boolean | undefined;
	request?: Record<string, unknown> | undefined;
	error?: string | undefined;
}

/** Secret request stream frame from fixtures/wire/frames.json, with optional shape changes. */
export function secretEventData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	const frame = cloneRecord(wireFixtures.frames.secret_event);
	const secret = cloneRecord(frame.secret);
	return { ...frame, secret: { ...secret, ...overrides } };
}

/**
 * The console fixture with one scripted secret request on home/7. The stream script fires once so
 * a save, cancel or remount cannot reopen the card.
 */
export function secretFixture(options: SecretFixtureOptions = {}): FakeGatewayOptions {
	const base = consoleFixture();
	const workspaceStates: Record<string, unknown> = {
		...(base.workspaceStates ?? {}),
	};
	if (options.substitutes === false) {
		const state = cloneRecord(workspaceStates.home);
		const engines = Array.isArray(state.engines) ? state.engines : [];
		state.engines = engines.map((engine) => {
			const entry = recordOf(engine);
			return Object.keys(entry).length === 0 ? engine : { ...entry, substitutes: false };
		});
		workspaceStates.home = state;
	}
	const fixture: FakeGatewayOptions = {
		...base,
		workspaceStates,
		streamDelayMs: 0,
		streamEvents: {
			"home/7": [
				{
					delayMs: 0,
					once: true,
					kind: "secret",
					data: secretEventData(options.request),
				},
			],
		},
	};
	if (options.error !== undefined) fixture.secretErrors = { answer: options.error };
	return fixture;
}

export async function openSecretRequest(): Promise<void> {
	await waitForTestId("secret-request-card", { timeoutMs: 6000 });
}

/** The wire fixture's queued stored-secret row of State.pending. */
const QUEUED_ROW = recordOf((recordOf(wireFixtures.state).pending as unknown[])[0]);
const ONE_TIME_ROW = recordOf((recordOf(wireFixtures.state).pending as unknown[])[1]);

export function queuedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { ...cloneRecord(QUEUED_ROW), ...overrides };
}

export function oneTimeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { ...cloneRecord(ONE_TIME_ROW), ...overrides };
}

/** The console fixture with a second session and the given requests in State.pending. */
export function pendingFixture(pending: Record<string, unknown>[]): FakeGatewayOptions {
	const base = consoleFixture();
	const state = cloneRecord(base.workspaceStates?.home);
	const conversations = Array.isArray(state.conversations) ? state.conversations : [];
	state.conversations = [
		...conversations,
		{
			...cloneRecord(conversations[0]),
			id: "8",
			title: "Budget page: images",
			running: false,
		},
	];
	state.pending = pending;
	const history = entriesOf([{ user: "Deploy the release." }]);
	return {
		...base,
		workspaceStates: { ...base.workspaceStates, home: state },
		entries: { "home/7": history, "home/8": history },
	};
}

/** A request as the transcript shows it: the agent's `secret` call and the record it left. */
export interface AskedSecret {
	requestId: string;
	name: string;
	description: string;
	hosts: string[];
	oneTime?: boolean | undefined;
	/** A request to delete the stored value, with what the gateway says about it. */
	action?: "remove" | undefined;
	scope?: "workspace" | "global" | undefined;
	revealsGlobal?: boolean | undefined;
	restartKind?: "worker" | "sandbox" | "worker-sandbox" | undefined;
}

export const removeGithub: AskedSecret = {
	requestId: "remove-github",
	name: "GITHUB_TOKEN",
	description: "Read-only token for the release script",
	hosts: ["api.github.com"],
	action: "remove",
	scope: "workspace",
	restartKind: "worker-sandbox",
};

export const github: AskedSecret = {
	requestId: "github",
	name: "GITHUB_TOKEN",
	description: "Read-only token for the release script",
	hosts: ["api.github.com"],
};

export const otp: AskedSecret = {
	requestId: "otp",
	name: "NPM_OTP",
	description: "Two-factor code for this publish",
	hosts: ["registry.npmjs.org"],
	oneTime: true,
};

export const npm: AskedSecret = {
	requestId: "npm",
	name: "NPM_TOKEN",
	description: "Publish the CLI package",
	hosts: ["registry.npmjs.org"],
};

export const long: AskedSecret = {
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

export type Turn = { user: string } | { agent: string } | { ask: AskedSecret };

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
						arguments: { action: turn.ask.action ?? "request", name: turn.ask.name },
					},
				],
			});
			add("pi.tool-result", {
				content:
					turn.ask.action === "remove"
						? `Queued the request to remove ${turn.ask.name} for the user.`
						: `Queued ${turn.ask.name} for the user.`,
				toolCallId: callId,
				toolName: "secret",
			});
		}
	}
	return entries;
}

const opening: Turn[] = [
	{ user: "Cut the release and publish the notes." },
	{
		agent: "The release script reads the repository through the API, so it needs a token.",
	},
];

export const asked: Turn[] = [
	...opening,
	{ ask: github },
	{ agent: "I will continue when GITHUB_TOKEN is saved." },
];

export const askedRemoval = (secret: AskedSecret = removeGithub): Turn[] => [
	{ user: "The release is out. Drop the GitHub token." },
	{ ask: secret },
];

export const askedOnce: Turn[] = [...opening, { ask: otp }];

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

export const answeredTurns = (
	outcome: "saved" | "cancelled",
	secret: AskedSecret = github,
): Turn[] => [
	...opening,
	{ ask: secret },
	{
		agent:
			outcome === "saved"
				? "The token is set. Running the release script now."
				: "I stopped before publishing, because the request was cancelled.",
	},
];

export interface TranscriptSecretOptions {
	waiting?: readonly AskedSecret[] | undefined;
	answered?:
		| readonly (AskedSecret & {
				outcome: "saved" | "cancelled" | "active" | "used" | "unused" | "removed" | "kept";
		  })[]
		| undefined;
	/** Why the gateway refuses an answer. */
	error?: string | undefined;
	admin?: boolean | undefined;
}

/** The console fixture with one conversation whose transcript holds the requests. */
export function transcriptFixture(
	turns: readonly Turn[],
	{ waiting = [], answered = [], admin = true, error }: TranscriptSecretOptions = {},
): FakeGatewayOptions {
	const base = consoleFixture();
	const state = cloneRecord(base.workspaceStates?.home);
	delete state.draft;
	state.admin = admin;
	// The shared fixture is a subagent, which locks the composer's pickers.
	state.subagent = false;
	// A queued request ends the agent's turn, so nothing is running while it waits.
	for (const conversation of [state.conversation, ...(state.conversations as unknown[])]) {
		recordOf(conversation).running = false;
	}
	state.pending = waiting.map((request) => ({
		...request,
		conversationId: "7",
		toolCallId: `call-${request.requestId}`,
		action: request.action ?? "request",
		queued: true,
	}));
	state.answeredSecrets = answered.map(({ requestId, name, outcome, oneTime }) => ({
		requestId,
		name,
		oneTime,
		outcome,
		conversationId: "7",
		toolCallId: `call-${requestId}`,
	}));
	const view = {
		...recordOf(cloneFixture(base.snapshot?.view)),
		entries: entriesOf(turns),
		docs: {},
	};
	return {
		...base,
		...(error === undefined ? {} : { secretErrors: { answer: error } }),
		workspaceStates: { home: state },
		entries: { "home/7": view.entries },
		snapshot: {
			version: "0.1.0-journey",
			view,
		} as FakeGatewayOptions["snapshot"] & object,
	};
}

/** Wait for the card and let the transcript finish its own scroll to the end. */
export async function shownCard(testId = "secret-request-card"): Promise<HTMLElement> {
	const found = await waitForTestId(testId, { timeoutMs: 6000 });
	await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
	return found;
}

export function revealCard(card: HTMLElement): void {
	const transcript = card.closest<HTMLElement>('[data-testid="transcript"]');
	if (transcript === null) return;
	transcript.scrollTop +=
		card.getBoundingClientRect().top - transcript.getBoundingClientRect().top - 8;
}

/** Leave the card above the view, as after a long run of later messages. */
export async function scrollPast(): Promise<void> {
	await shownCard();
	await waitFor(() => {
		const transcript = findTestId("transcript");
		if (transcript === null) return null;
		transcript.scrollTop = transcript.scrollHeight;
		return findTestId("secret-cue");
	}, "the off-screen cue did not appear");
}
