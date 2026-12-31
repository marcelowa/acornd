import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	clickDialogButton,
	clickEnabledTestId,
	fillTestId,
	holdBridgeMethod,
	waitForDialogText,
	waitForEnabled,
	waitForTestId,
	waitForTestIdText,
	waitUntilGone,
} from "../../../storybook/play";
import {
	authEvent,
	immediateAuth,
	openProviderMethodPicker,
	pause,
	providerFixture,
	startProviderMethod,
	wireAuthEvent,
} from "./providerLoginStoryData";

const MODELS_ROUTE = "/settings/models?workspace=home&view=settings";
const START_ERROR = "gateway: provider login response did not include an authId";

const meta = {
	title: "Features/ProviderLogin",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ProviderLoginMethodPicker: Story = {
	name: "Login: Method picker — Sign in and API key",
	parameters: {
		storybook: {
			fixture: providerFixture(),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openProviderMethodPicker();
	},
};

export const ProviderLoginStarting: Story = {
	name: "Login: Starting — Starting api key…",
	parameters: {
		storybook: {
			fixture: providerFixture(),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openProviderMethodPicker();
		holdBridgeMethod("startProviderLogin");
		await clickEnabledTestId("provider-method-api_key");
		await waitForTestIdText("provider-starting", "Starting api key…");
	},
};

export const ProviderLoginStartError: Story = {
	name: "Login: Start error — above the methods",
	parameters: {
		storybook: {
			fixture: providerFixture({ startError: START_ERROR }),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestIdText("provider-start-error", START_ERROR);
		await waitForTestId("provider-method-oauth");
	},
};

export const ProviderLoginInfoNotice: Story = {
	name: "Login: Info notice — hello and docs link",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [immediateAuth(wireAuthEvent("auth_info"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-notice-info", "hello");
		await waitForTestIdText("provider-auth-notice-info", "docs");
	},
};

export const ProviderLoginAuthUrlNotice: Story = {
	name: "Login: Auth URL notice — open it",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [immediateAuth(wireAuthEvent("auth_auth_url"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-notice-url", "https://example.com/login");
		await waitForTestIdText("provider-auth-notice-url", "open it");
	},
};

export const ProviderLoginDeviceCodeNotice: Story = {
	name: "Login: Device code notice — device code ABCD and Open",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [immediateAuth(wireAuthEvent("auth_device_code"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-user-code", "ABCD");
		await waitForTestIdText("provider-auth-notice-code", "https://example.com/device");
	},
};

export const ProviderLoginProgress: Story = {
	name: "Login: Progress — waiting",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [immediateAuth(wireAuthEvent("auth_progress"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-status", "waiting");
	},
};

export const ProviderLoginTextPrompt: Story = {
	name: "Login: Text prompt — Enter value",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "text",
								message: "Enter value",
								placeholder: "value",
							}),
						),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-auth-input");
		await waitForDialogText("provider-login-dialog", "Enter value");
	},
};

export const ProviderLoginSecretPrompt: Story = {
	name: "Login: Secret prompt — API key",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "secret",
								message: "API key",
								placeholder: "sk-...",
							}),
						),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-auth-input");
		await waitForDialogText("provider-login-dialog", "API key");
	},
};

export const ProviderLoginSelectPrompt: Story = {
	name: "Login: Select prompt — Pick one",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [immediateAuth(wireAuthEvent("auth_prompt"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-prompt-option-a");
		await waitForDialogText("provider-login-dialog", "Pick one");
	},
};

export const ProviderLoginManualCodePrompt: Story = {
	name: "Login: Manual code prompt — Code",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "manual_code",
								message: "Code",
								placeholder: "code",
							}),
						),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-auth-input");
		await waitForDialogText("provider-login-dialog", "Code");
	},
};

export const ProviderLoginAnswering: Story = {
	name: "Login: Answering — Saving… disabled",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "secret",
								message: "API key",
								placeholder: "sk-...",
							}),
						),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-auth-input");
		// The prompt effect clears the answer after its first paint; wait for that before typing.
		await pause(50);
		holdBridgeMethod("answerProviderAuth");
		await fillTestId("provider-auth-input", "sk-test");
		await waitForEnabled("provider-prompt-answer");
		await clickEnabledTestId("provider-prompt-answer");
		await waitForTestIdText("provider-prompt-answer", "Saving…");
	},
};

export const ProviderLoginPromptCancelled: Story = {
	name: "Login: Prompt cancelled — Finishing sign-in…",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "text",
								message: "Enter value",
								placeholder: "value",
							}),
						),
						immediateAuth({ kind: "prompt_cancelled", promptId: "p1" }),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-status", "Finishing sign-in…");
	},
};

export const ProviderLoginPromptAnswered: Story = {
	name: "Login: Prompt answered — Saving the key…",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth(
							authEvent({
								kind: "prompt",
								promptId: "p1",
								promptType: "secret",
								message: "API key",
								placeholder: "sk-...",
							}),
						),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestId("provider-auth-input");
		// The prompt effect clears the answer after its first paint; wait for that before typing.
		await pause(50);
		await fillTestId("provider-auth-input", "sk-test");
		await waitForEnabled("provider-prompt-answer");
		await clickEnabledTestId("provider-prompt-answer");
		await waitForTestIdText("provider-auth-status", "Saving the key…");
	},
};

export const ProviderLoginOutcomeSuccess: Story = {
	name: "Login: Outcome success — Anthropic connected.",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [immediateAuth({ kind: "done", providerId: "anthropic" })],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestIdText("provider-auth-done", "Anthropic connected.");
		await waitForDialogText(
			"provider-login-dialog",
			"Connected. Its models are in the picker now.",
		);
	},
};

export const ProviderLoginOutcomeError: Story = {
	name: "Login: Outcome error — API key was rejected, Try again",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:api_key": [
						immediateAuth({
							kind: "error",
							message: "gateway: API key was rejected",
						}),
					],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("api_key");
		await waitForTestIdText("provider-auth-error", "gateway: API key was rejected");
		await waitForTestIdText("provider-auth-retry", "Try again");
	},
};

export const ProviderLoginCancelled: Story = {
	name: "Login: Cancelled — Cancel sign-in returns to Models",
	parameters: {
		storybook: {
			fixture: providerFixture({
				scripts: {
					"anthropic:oauth": [immediateAuth(wireAuthEvent("auth_progress"))],
				},
			}),
			route: MODELS_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await startProviderMethod("oauth");
		await waitForTestIdText("provider-auth-status", "waiting");
		await clickDialogButton("provider-login-dialog", "Cancel sign-in");
		await waitUntilGone("provider-login-dialog");
	},
};
