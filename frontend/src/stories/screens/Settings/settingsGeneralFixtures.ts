import {
	defaultGateways,
	defaultSlice8DefaultsState,
	type FakeGatewayOptions,
	type FakeMethodOverride,
	type FakeRemoteConfig,
	type FakeSessionConfig,
	type FakeSlice8Config,
} from "../../../storybook/fakeGateway";
import { cloneFixture, wireFixtures } from "../../../storybook/wireFixtures";

export const SETTINGS_WORKSPACE = "home";

/** Provider catalog shape used by the existing Settings journeys. */
export const settingsCatalog = {
	providers: [
		{
			id: "anthropic",
			name: "Anthropic",
			authenticated: false,
			authTypes: ["api_key", "oauth"],
			models: [
				{
					id: "sonnet-4.5",
					name: "sonnet-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
				{
					id: "haiku-4.5",
					name: "haiku-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium"],
				},
				{
					id: "opus-4.5",
					name: "opus-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
		{
			id: "openai",
			name: "OpenAI",
			authenticated: true,
			authType: "api_key",
			source: "env",
			authTypes: ["api_key"],
			models: [
				{
					id: "gpt-5.2",
					name: "gpt-5.2",
					contextWindow: 400000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
	],
};

const defaultAllowlist: Record<string, string[]> = {
	anthropic: ["sonnet-4.5", "haiku-4.5"],
	openai: ["gpt-5.2"],
};

function settingsDefaults(
	overrides: Record<string, unknown> = {},
	admin?: boolean,
): Record<string, unknown> {
	return {
		...cloneFixture(defaultSlice8DefaultsState),
		...(admin === undefined ? {} : { admin }),
		...overrides,
	};
}

function settingsProviderState(
	defaultOverrides: Record<string, unknown>,
	admin: boolean | undefined,
	stateOverrides: Record<string, unknown> | undefined,
): Record<string, unknown> {
	const state = cloneFixture(wireFixtures.state) as Record<string, unknown>;
	const defaults = settingsDefaults(defaultOverrides, admin);
	const merged: Record<string, unknown> = {
		...state,
		...defaults,
		workspace: state.workspace,
		workspaces: state.workspaces,
		conversations: state.conversations,
		providers: state.providers,
		update: undefined,
	};
	if (stateOverrides !== undefined) Object.assign(merged, stateOverrides);
	return merged;
}

export interface SettingsFixtureInput {
	admin?: boolean | undefined;
	catalog?: unknown;
	allowlist?: Record<string, string[]> | undefined;
	defaults?: Record<string, unknown> | undefined;
	state?: Record<string, unknown> | undefined;
	session?: Partial<FakeSessionConfig> | undefined;
	gateways?: FakeGatewayOptions["gateways"] | undefined;
	overrides?: Record<string, FakeMethodOverride | undefined> | undefined;
	gates?: string[] | undefined;
	slice8?: FakeSlice8Config | undefined;
	remote?: FakeRemoteConfig | undefined;
	providerErrors?: Record<string, string> | undefined;
}

/** Settings fixture built on the shared wire state and fake gateway defaults. */
export function settingsFixture(input: SettingsFixtureInput = {}): FakeGatewayOptions {
	const defaults = input.defaults ?? {};
	const providerState = settingsProviderState(defaults, input.admin, input.state);
	const slice8Defaults = {
		...settingsDefaults(defaults, input.admin),
		...(input.state ?? {}),
	};
	const gateways = input.gateways ?? cloneFixture(defaultGateways);
	const activeId = gateways[0]?.id ?? "coding";
	const session: FakeSessionConfig = {
		setup: false,
		signedIn: true,
		email: "marcelo@waisman.dev",
		...(input.session ?? {}),
	};
	return {
		gateways,
		activeId,
		providerCatalog: input.catalog ?? cloneFixture(settingsCatalog),
		providerAllowlist: input.allowlist ?? cloneFixture(defaultAllowlist),
		providerState,
		providerErrors: input.providerErrors ?? {},
		session,
		overrides: input.overrides ?? {},
		gates: input.gates ?? [],
		slice8: {
			defaultsState: slice8Defaults,
			...(input.slice8 ?? {}),
		},
		...(input.remote === undefined ? {} : { remote: input.remote }),
	};
}

export function settingsRoute(pane?: string): string {
	const base =
		pane === undefined || pane === "" ? "/settings" : `/settings/${encodeURIComponent(pane)}`;
	return `${base}?view=settings&workspace=${SETTINGS_WORKSPACE}`;
}
