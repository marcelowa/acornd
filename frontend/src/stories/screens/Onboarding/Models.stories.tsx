import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { OnboardingStep } from "../../../onboardingData";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	failBridgeMethod,
	holdBridgeMethod,
	onboardingCatalog,
	onboardingFixture,
	onboardingProvider,
	settleBridgeMethod,
	waitForGone,
	waitForPressed,
	waitForText,
	waitForTextInPage,
	waitForValue,
} from "./onboardingStoryData";

const meta = {
	title: "Screens/Onboarding/Models",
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

export const ModelsLoading: Story = {
	name: "Models: Loading — Loading…",
	parameters: at(
		"models",
		onboardingFixture({ overrides: { providerCatalog: { gate: "models-loading" } } }),
	),
	play: async () => {
		await waitForTestId("onboarding-models-loading");
	},
};

export const ModelsLoadError: Story = {
	name: "Models: Load error — gateway: provider catalog failed: 502",
	parameters: at(
		"models",
		onboardingFixture({ providerErrors: { catalog: "gateway: provider catalog failed: 502" } }),
	),
	play: async () => {
		await waitForTestId("onboarding-models-error");
		await waitForText("onboarding-models-error", "gateway: provider catalog failed: 502");
	},
};

export const ModelsEmpty: Story = {
	name: "Models: Empty — No providers connected",
	parameters: at("models", onboardingFixture({ providerCatalog: { providers: [] } })),
	play: async () => {
		await waitForTestId("onboarding-models-empty");
		await waitForText("onboarding-models-empty", "No providers connected");
	},
};

export const ModelsNoModels: Story = {
	name: "Models: No models — Anthropic shows No models",
	parameters: at(
		"models",
		onboardingFixture({
			providerCatalog: onboardingCatalog([
				onboardingProvider("anthropic", {
					authenticated: true,
					authType: "api_key",
					authTypes: ["api_key"],
					models: [],
				}),
			]),
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-models-loading");
		await waitForGone("onboarding-models-loading");
		await waitForTextInPage("No models");
	},
};

export const ModelsDefaultEmpty: Story = {
	name: "Models: Default empty — No allowed models, switches off",
	parameters: at("models", onboardingFixture({ providerAllowlist: {} })),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-opus-4.5");
		await waitForValue("onboarding-default-model", "");
		await waitForPressed("onboarding-allow-anthropic-opus-4.5", "false");
	},
};

export const ModelsAllowSwitches: Story = {
	name: "Models: Allow switches — default anthropic/sonnet-4.5",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-sonnet-4.5");
		await waitForValue("onboarding-default-model", "anthropic/sonnet-4.5");
		await waitForPressed("onboarding-allow-anthropic-sonnet-4.5", "true");
		await waitForPressed("onboarding-allow-anthropic-opus-4.5", "false");
	},
};

export const ModelsAllowAll: Story = {
	name: "Models: Allow all — every model switch on",
	parameters: at("models", onboardingFixture({ providerAllowlist: {} })),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-opus-4.5");
		await clickTestId("onboarding-allow-all");
		await waitForPressed("onboarding-allow-anthropic-opus-4.5", "true");
		await waitForPressed("onboarding-allow-openai-gpt-5.2", "true");
		await waitForValue("onboarding-default-model", "anthropic/sonnet-4.5");
	},
};

export const ModelsActionError: Story = {
	name: "Models: Action error — gateway: status 502",
	parameters: at(
		"models",
		onboardingFixture({
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
			providerErrors: { setAllowlist: "gateway: status 502" },
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-opus-4.5");
		await clickTestId("onboarding-allow-anthropic-opus-4.5");
		await clickTestId("onboarding-models-done");
		await waitForText("onboarding-models-action-error", "gateway: status 502");
	},
};

export const ModelsSaving: Story = {
	name: "Models: Saving — Saving…",
	parameters: at(
		"models",
		onboardingFixture({ providerAllowlist: { anthropic: ["sonnet-4.5"] } }),
	),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-opus-4.5");
		await clickTestId("onboarding-allow-anthropic-opus-4.5");
		holdBridgeMethod("setProviderAllowlist");
		await clickTestId("onboarding-models-done");
		await waitForText("onboarding-models-done", "Saving…");
	},
};

export const ModelsSkipping: Story = {
	name: "Models: Skipping — Finishing…",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-models-skip");
		holdBridgeMethod("closeWindow");
		await clickTestId("onboarding-models-skip");
		await waitForText("onboarding-models-skip", "Finishing…");
	},
};

export const ConnectedFinished: Story = {
	name: "Connected: Finished — onboarding finished, Done",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-models-skip");
		settleBridgeMethod("closeWindow");
		await clickTestId("onboarding-models-skip");
		await waitForTestId("onboarding-done");
		await waitForTextInPage("Connected");
	},
};

export const ConnectedCloseError: Story = {
	name: "Connected: Close error — gateway: status 502",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-models-skip");
		failBridgeMethod("closeWindow", "gateway: status 502");
		await clickTestId("onboarding-models-skip");
		await waitForTestId("onboarding-finish-error");
		await waitForText("onboarding-finish-error", "gateway: status 502");
	},
};
