import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import { manyProvidersFixture, modelsFixture, providerCatalog } from "./settingsModelsFixtures";

function storybook(fixture: FakeGatewayOptions, provider?: string) {
	const path = provider === undefined ? "/settings/models" : `/settings/models/${provider}`;
	return {
		storybook: { fixture, route: `${path}?workspace=home&view=settings`, workspace: "home" },
	};
}

/** Types into a search field the way React hears it. */
async function fill(testId: string, value: string): Promise<void> {
	const input = await waitForTestId(testId);
	if (!(input instanceof HTMLInputElement)) throw new Error(`${testId} is not an input`);
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

const meta = {
	title: "Screens/Settings/ModelsCompact",
	component: App,
	globals: { layout: "compact" },
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {
	name: "List: Providers — Connected and Not connected",
	parameters: storybook(manyProvidersFixture()),
	play: async () => {
		await waitForTestId("provider-select-openai");
	},
};

export const ListSearch: Story = {
	name: "List: Search — open leaves OpenAI and OpenRouter",
	parameters: storybook(manyProvidersFixture()),
	play: async () => {
		await fill("provider-search", "open");
	},
};

export const ListSearchNoMatch: Story = {
	name: "List: Search no match — No provider matches.",
	parameters: storybook(manyProvidersFixture()),
	play: async () => {
		await fill("provider-search", "zzz");
	},
};

export const ListLoading: Story = {
	name: "List: Loading — progress bar and skeleton",
	parameters: storybook(
		modelsFixture({ overrides: { providerCatalog: { gate: "provider_catalog" } } }),
	),
	play: async () => {
		await waitForTestId("settings-loading");
	},
};

export const ListError: Story = {
	name: "List: Error — provider catalog failed: 502, Retry",
	parameters: storybook(
		modelsFixture({
			providerErrors: { catalog: "gateway: provider catalog failed: 502" },
		}),
	),
	play: async () => {
		await waitForTestId("settings-error");
	},
};

export const ListEmpty: Story = {
	name: "List: Empty — No providers",
	parameters: storybook(
		modelsFixture({ providerCatalog: { providers: [] }, providerAllowlist: {} }),
	),
	play: async () => {
		await waitForTestId("providers-refresh");
	},
};

export const NotConnected: Story = {
	name: "Provider: Not connected — Anthropic, Connect",
	parameters: storybook(modelsFixture(), "anthropic"),
	play: async () => {
		await waitForTestId("provider-connect");
	},
};

export const Connected: Story = {
	name: "Provider: Connected — OpenAI, key on file, Sign out",
	parameters: storybook(modelsFixture(), "openai"),
	play: async () => {
		await waitForTestId("provider-sign-out");
	},
};

export const SignOut: Story = {
	name: "Provider: Sign out — Forget key and Keep",
	parameters: storybook(modelsFixture(), "openai"),
	play: async () => {
		await clickTestId("provider-sign-out");
		await waitForTestId("provider-sign-out-confirm");
	},
};

export const FilterNoMatch: Story = {
	name: "Provider: Filter no match — No models",
	parameters: storybook(modelsFixture(), "anthropic"),
	play: async () => {
		await fill("model-filter", "zzz");
	},
};

export const NoModels: Story = {
	name: "Provider: Empty — 0 of 0 allowed, No models",
	parameters: storybook(
		modelsFixture({
			providerCatalog: {
				providers: providerCatalog().providers.map((provider) =>
					provider.id === "anthropic" ? { ...provider, models: [] } : provider,
				),
			},
			providerAllowlist: {},
		}),
		"anthropic",
	),
	play: async () => {
		await waitForTestId("provider-connect");
	},
};

export const ProviderLoading: Story = {
	name: "Provider: Loading — skeleton under Models & providers",
	parameters: storybook(
		modelsFixture({ overrides: { providerCatalog: { gate: "provider_catalog" } } }),
		"openai",
	),
	play: async () => {
		await waitForTestId("settings-loading");
	},
};

export const ProviderError: Story = {
	name: "Provider: Error — provider catalog failed: 502, Retry",
	parameters: storybook(
		modelsFixture({
			providerErrors: { catalog: "gateway: provider catalog failed: 502" },
		}),
		"openai",
	),
	play: async () => {
		await waitForTestId("settings-error");
	},
};

export const NotFound: Story = {
	name: "Provider: Unknown address — Provider not found",
	parameters: storybook(modelsFixture(), "gone"),
	play: async () => {
		await waitForTestId("providers-refresh");
	},
};

export const ActionError: Story = {
	name: "Provider: Action error — only its admin may do it, Dismiss",
	parameters: storybook(
		modelsFixture({
			providerErrors: {
				setAllowlist: "this is the install's own business, and only its admin may do it",
			},
		}),
		"anthropic",
	),
	play: async () => {
		await clickTestId("allow-anthropic-haiku-4.5");
		await waitForTestId("settings-action-error");
	},
};

export const AuthStreamError: Story = {
	name: "Provider: Auth stream error — connection reset",
	parameters: storybook(
		modelsFixture({
			providerErrors: { subscribe: "gateway: auth stream failed: connection reset" },
		}),
		"anthropic",
	),
	play: async () => {
		await waitForTestId("settings-auth-stream-error");
	},
};

export const Connect: Story = {
	name: "Provider: Connect — sign-in method picker",
	parameters: storybook(modelsFixture(), "anthropic"),
	play: async () => {
		await clickTestId("provider-connect");
		await waitForTestId("provider-login-dialog");
	},
};
