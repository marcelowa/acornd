import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { OnboardingStep } from "../../../onboardingData";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	onboardingCatalog,
	onboardingFixture,
	onboardingProvider,
	waitForGone,
	waitForText,
	waitForTextInPage,
} from "./onboardingStoryData";

const meta = {
	title: "Screens/Onboarding/Provider",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function at(step: OnboardingStep, fixture: FakeGatewayOptions) {
	return { storybook: { fixture, route: `/setup/${step}` } };
}

export const ProviderLoading: Story = {
	name: "Provider: Loading — Loading…",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: false,
					authTypes: ["api_key"],
				}),
			]),
			overrides: { providerCatalog: { gate: "provider-loading" } },
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-provider-loading");
	},
};

export const ProviderEmpty: Story = {
	name: "Provider: Empty — No providers",
	parameters: at("provider", onboardingFixture({ providerCatalog: { providers: [] } })),
	play: async () => {
		await waitForTestId("onboarding-provider-empty");
		await waitForText("onboarding-provider-empty", "No providers");
	},
};

export const ProviderLoadError: Story = {
	name: "Provider: Error — gateway: provider catalog failed: 502, Retry",
	parameters: at(
		"provider",
		onboardingFixture({ providerErrors: { catalog: "gateway: provider catalog failed: 502" } }),
	),
	play: async () => {
		await waitForTestId("onboarding-provider-error");
		await waitForText("onboarding-provider-error", "gateway: provider catalog failed: 502");
		await waitForTestId("onboarding-provider-retry");
	},
};

export const ProviderStreamError: Story = {
	name: "Provider: Stream error — gateway: auth stream failed: connection reset",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: false,
					authTypes: ["api_key"],
				}),
			]),
			providerErrors: { subscribe: "gateway: auth stream failed: connection reset" },
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-provider-stream-error");
		await waitForText("onboarding-provider-stream-error", "gateway: auth stream failed");
		await waitForTestId("onboarding-provider-connect-anthropic");
	},
};

export const ProviderActionError: Story = {
	name: "Provider: Action error — gateway: status 502",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: false,
					authTypes: ["api_key"],
				}),
			]),
			providerAuthScripts: {
				"anthropic:api_key": [
					{
						immediate: true,
						event: {
							kind: "prompt",
							promptId: "p1",
							promptType: "secret",
							message: "API key",
							placeholder: "sk-...",
						},
					},
				],
			},
			providerErrors: { cancel: "gateway: status 502" },
		}),
	),
	play: async () => {
		await clickTestId("onboarding-provider-connect-anthropic");
		await waitForTestId("provider-login-dialog");
		await waitForTestId("provider-cancel-flow");
		await clickTestId("provider-cancel-flow");
		await waitForText("onboarding-provider-action-error", "gateway: status 502");
		await waitForGone("provider-login-dialog");
	},
};

export const ProviderList: Story = {
	name: "Provider: List — Anthropic connected, OpenAI not connected",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: true,
					authType: "api_key",
					authTypes: ["api_key"],
				}),
				onboardingProvider("openai", {
					authenticated: false,
					authTypes: ["api_key"],
				}),
			]),
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-provider-connect-openai");
		await waitForTextInPage("key on file · api_key");
		await waitForTextInPage("not connected");
	},
};

export const ProviderLoginDialog: Story = {
	name: "Provider: Login dialog — Connect Anthropic",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: false,
					authTypes: ["api_key", "oauth"],
				}),
			]),
		}),
	),
	play: async () => {
		await clickTestId("onboarding-provider-connect-anthropic");
		await waitForTestId("provider-login-dialog");
		await waitForTestId("provider-method-api_key");
		await waitForTestId("provider-method-oauth");
	},
};

export const ProviderLoginPrompt: Story = {
	name: "Provider: Login prompt — API key",
	parameters: at(
		"provider",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: false,
					authTypes: ["api_key"],
				}),
			]),
			providerAuthScripts: {
				"anthropic:api_key": [
					{
						immediate: true,
						event: {
							kind: "prompt",
							promptId: "p1",
							promptType: "secret",
							message: "API key",
							placeholder: "sk-...",
						},
					},
				],
			},
		}),
	),
	play: async () => {
		await clickTestId("onboarding-provider-connect-anthropic");
		await waitForTestId("provider-login-dialog");
		await waitForTestId("provider-auth-input");
		await waitForTextInPage("API key");
	},
};
