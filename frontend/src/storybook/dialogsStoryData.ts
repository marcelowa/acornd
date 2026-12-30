import type { ProviderAuthEvent } from "../bridge";
import { parseProviderAuthEvent } from "../providerData";
import type { FakeGatewayOptions, FakeProviderAuthScript } from "./fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "./fixtures";

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function cloneRecord(value: unknown): Record<string, unknown> {
	return cloneFixture(recordOf(value));
}

/** Parse a provider auth event from a fixture or test shape before it enters a story script. */
export function authEvent(raw: unknown): ProviderAuthEvent {
	const event = parseProviderAuthEvent(raw);
	if (event === null) throw new Error("the provider auth fixture event is not valid");
	return event;
}

/** Read one of the gateway auth frames recorded in fixtures/wire/frames.json. */
export function wireAuthEvent(name: string): ProviderAuthEvent {
	const frame = recordOf(wireFixtures.frames[name]);
	return authEvent(frame.event);
}

export function immediateAuth(event: ProviderAuthEvent): FakeProviderAuthScript {
	return { immediate: true, event };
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

function fixtureProvider(): Record<string, unknown> {
	const state = recordOf(wireFixtures.state);
	const providers = Array.isArray(state.providers) ? state.providers : [];
	const first = recordOf(providers[0]);
	return { ...cloneRecord(first), authenticated: false };
}

export interface ProviderFixtureOptions {
	scripts?: Record<string, FakeProviderAuthScript[]> | undefined;
	startError?: string | undefined;
}

/** Console fixture plus the unauthenticated Anthropic provider from fixtures/wire/state.json. */
export function providerFixture(options: ProviderFixtureOptions = {}): FakeGatewayOptions {
	const base = consoleFixture();
	return {
		...base,
		providerCatalog: { providers: [fixtureProvider()] },
		providerAllowlist: {},
		...(options.scripts === undefined ? {} : { providerAuthScripts: options.scripts }),
		...(options.startError === undefined
			? {}
			: {
					providerStartErrors: {
						"anthropic:api_key": options.startError,
						"anthropic:oauth": options.startError,
					},
				}),
	};
}

export interface StepUpFixtureOptions {
	passkeysAvailable?: boolean | undefined;
}

/** Signed-in fixture whose next sensitive action asks for a recent sign-in. */
export function stepUpFixture(options: StepUpFixtureOptions = {}): FakeGatewayOptions {
	const base = consoleFixture();
	const session = base.session ?? {};
	return {
		...base,
		session: {
			...session,
			setup: false,
			signedIn: true,
			stepUpRequired: true,
			passkeysAvailable: options.passkeysAvailable === true,
		},
	};
}
