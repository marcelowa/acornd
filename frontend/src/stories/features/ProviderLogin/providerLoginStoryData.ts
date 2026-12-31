import type { ProviderAuthEvent } from "../../../bridge";
import { parseProviderAuthEvent } from "../../../providerData";
import type { FakeGatewayOptions, FakeProviderAuthScript } from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "../../../storybook/fixtures";
import { clickEnabledTestId, waitForTestId } from "../../../storybook/play";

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

export interface ProviderFixtureOptions {
	scripts?: Record<string, FakeProviderAuthScript[]> | undefined;
	startError?: string | undefined;
}

function fixtureProvider(): Record<string, unknown> {
	const state = recordOf(wireFixtures.state);
	const providers = Array.isArray(state.providers) ? state.providers : [];
	const first = recordOf(providers[0]);
	return { ...cloneRecord(first), authenticated: false };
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

export function pause(ms: number): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

export async function openProviderMethodPicker(): Promise<void> {
	await waitForTestId("provider-connect");
	await clickEnabledTestId("provider-connect");
	await waitForTestId("provider-login-dialog");
	await waitForTestId("provider-method-api_key");
	await waitForTestId("provider-method-oauth");
}

export async function startProviderMethod(method: "api_key" | "oauth"): Promise<void> {
	await openProviderMethodPicker();
	await clickEnabledTestId(`provider-method-${method}`);
}
