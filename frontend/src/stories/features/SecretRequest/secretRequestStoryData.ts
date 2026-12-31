import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "../../../storybook/fixtures";
import { waitForTestId } from "../../../storybook/play";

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
	const workspaceStates: Record<string, unknown> = { ...(base.workspaceStates ?? {}) };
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
	await waitForTestId("secret-request-dialog");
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
		{ ...cloneRecord(conversations[0]), id: "8", title: "Budget page: images", running: false },
	];
	state.pending = pending;
	return { ...base, workspaceStates: { ...base.workspaceStates, home: state } };
}
