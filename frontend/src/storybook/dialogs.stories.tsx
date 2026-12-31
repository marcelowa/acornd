import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import {
	authEvent,
	immediateAuth,
	providerFixture,
	secretFixture,
	stepUpFixture,
	wireAuthEvent,
} from "./dialogsStoryData";
import { clickTestId, findTestId, waitForTestId } from "./play";

const meta = {
	title: "Screens/Dialogs",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const MODELS_ROUTE = "/settings/models?workspace=home&view=settings";
const PEOPLE_ROUTE = "/settings/people?workspace=home&view=settings";
const SECRET_REFUSAL =
	"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";
const START_ERROR = "gateway: provider login response did not include an authId";

function waitFor<T>(probe: () => T | null, label: string, timeoutMs = 4000): Promise<T> {
	const started = Date.now();
	return new Promise<T>((resolve, reject) => {
		const check = (): void => {
			const found = probe();
			if (found !== null) {
				resolve(found);
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				reject(new Error(label));
				return;
			}
			window.setTimeout(check, 20);
		};
		check();
	});
}

function waitUntil(probe: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
	return waitFor(() => (probe() ? document.documentElement : null), label, timeoutMs).then(
		() => undefined,
	);
}

function pause(ms: number): Promise<void> {
	return new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

async function fillTestId(
	testId: string,
	value: string,
): Promise<HTMLInputElement | HTMLTextAreaElement> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
		throw new Error(`data-testid="${testId}" is not a text field`);
	}
	const descriptor =
		element instanceof HTMLInputElement
			? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
			: Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
	if (descriptor?.set === undefined) {
		throw new Error(`data-testid="${testId}" has no native value setter`);
	}
	descriptor.set.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
	return element;
}

async function waitForEnabled(testId: string): Promise<HTMLElement> {
	return waitFor(() => {
		const found = findTestId(testId);
		if (found === null) return null;
		if (
			(found instanceof HTMLButtonElement ||
				found instanceof HTMLInputElement ||
				found instanceof HTMLTextAreaElement) &&
			found.disabled
		) {
			return null;
		}
		return found;
	}, `enabled data-testid="${testId}" did not appear`);
}

async function clickEnabledTestId(testId: string): Promise<void> {
	const element = await waitForEnabled(testId);
	element.click();
}

function findButtonIn(testId: string, text: string): HTMLButtonElement | null {
	const root = findTestId(testId);
	if (root === null) return null;
	for (const button of root.querySelectorAll("button")) {
		if (button instanceof HTMLButtonElement && button.textContent?.trim() === text) {
			return button;
		}
	}
	return null;
}

async function clickDialogButton(dialogTestId: string, text: string): Promise<void> {
	const button = await waitFor(
		() => findButtonIn(dialogTestId, text),
		`button "${text}" in ${dialogTestId} did not appear`,
	);
	button.click();
}

async function waitForTestIdText(testId: string, text: string): Promise<void> {
	await waitFor(() => {
		const found = findTestId(testId);
		if (found === null || found.textContent?.includes(text) !== true) return null;
		return found;
	}, `text "${text}" in data-testid="${testId}" did not appear`);
}

async function waitForDialogText(dialogTestId: string, text: string): Promise<void> {
	await waitFor(() => {
		const root = findTestId(dialogTestId);
		if (root === null || root.textContent?.includes(text) !== true) return null;
		return root;
	}, `text "${text}" in ${dialogTestId} did not appear`);
}

async function waitUntilGone(testId: string): Promise<void> {
	await waitUntil(() => findTestId(testId) === null, `data-testid="${testId}" did not disappear`);
}

type HoldableMethod =
	| "startProviderLogin"
	| "answerProviderAuth"
	| "answerSecretRequest"
	| "verifySession"
	| "verifySessionPasskey";

/**
 * The shared fake bridge has no delay hook for these calls. Replacing just the one call the story
 * waits on keeps the dialog in its in-flight state without adding a second bridge.
 */
function holdBridgeMethod(method: HoldableMethod): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("the story bridge is not installed");
	const pending = (): Promise<never> => new Promise<never>(() => undefined);
	switch (method) {
		case "startProviderLogin":
			bridge.startProviderLogin = () => pending();
			return;
		case "answerProviderAuth":
			bridge.answerProviderAuth = () => pending();
			return;
		case "answerSecretRequest":
			bridge.answerSecretRequest = () => pending();
			return;
		case "verifySession":
			bridge.verifySession = () => pending();
			return;
		case "verifySessionPasskey":
			bridge.verifySessionPasskey = () => pending();
			return;
	}
}

async function openSecretRequest(): Promise<void> {
	await waitForTestId("secret-request-dialog");
}

async function openProviderMethodPicker(): Promise<void> {
	await waitForTestId("provider-connect");
	await clickEnabledTestId("provider-connect");
	await waitForTestId("provider-login-dialog");
	await waitForTestId("provider-method-api_key");
	await waitForTestId("provider-method-oauth");
}

async function startProviderMethod(method: "api_key" | "oauth"): Promise<void> {
	await openProviderMethodPicker();
	await clickEnabledTestId(`provider-method-${method}`);
}

async function openStepUp(): Promise<void> {
	await waitForTestId("person-add");
	await clickEnabledTestId("person-add");
	await fillTestId("person-email", "ana@example.com");
	await waitForEnabled("person-save");
	await clickEnabledTestId("person-save");
	await waitForTestId("step-up-dialog");
}

export const SecretRequestCard: Story = {
	name: "Secret request — Set TOKEN, existing value kept blank",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitFor(() => {
			const input = findTestId("secret-request-value");
			return input instanceof HTMLInputElement &&
				input.placeholder === "leave blank to keep the stored value"
				? input
				: null;
		}, "the existing secret placeholder did not appear");
	},
};

export const SecretRequestEnvironmentEngine: Story = {
	name: "Secret request — environment engine, value enters the sandbox",
	parameters: {
		storybook: {
			fixture: secretFixture({ substitutes: false }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText("secret-request-dialog", "sandbox environment");
		await waitForDialogText(
			"secret-request-dialog",
			"The value enters this sandbox's environment, where a command can read it.",
		);
	},
};

export const SecretRequestHostsRequired: Story = {
	name: "Secret request — allowed hosts (required), Save disabled",
	parameters: {
		storybook: {
			fixture: secretFixture({ request: { hosts: undefined } }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText(
			"secret-request-dialog",
			"A secret with no hosts cannot be used on this engine.",
		);
	},
};

export const SecretRequestValidationDisabled: Story = {
	name: "Secret request — Choose at least one location, Save disabled",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickTestId("secret-request-sub-headers");
		await clickTestId("secret-request-sub-body");
		await waitForDialogText("secret-request-dialog", "Choose at least one location.");
		await waitUntil(() => {
			const button = findButtonIn("secret-request-dialog", "Save secret");
			return button !== null && button.disabled;
		}, "Save secret did not become disabled");
	},
};

export const SecretRequestSaving: Story = {
	name: "Secret request — Saving… disabled",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		holdBridgeMethod("answerSecretRequest");
		await clickDialogButton("secret-request-dialog", "Save secret");
		await waitForTestIdText("secret-request-dialog", "Saving…");
	},
};

export const SecretRequestSaveError: Story = {
	name: "Secret request — save error, Nothing was saved",
	parameters: {
		storybook: {
			fixture: secretFixture({ error: SECRET_REFUSAL }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickDialogButton("secret-request-dialog", "Save secret");
		await waitForDialogText("secret-request-dialog", SECRET_REFUSAL);
	},
};

export const SecretRequestCancelled: Story = {
	name: "Secret request — Not now closes the card",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickDialogButton("secret-request-dialog", "Not now");
		await waitUntilGone("secret-request-dialog");
	},
};

export const ProviderLoginMethodPicker: Story = {
	name: "Provider login — method picker, Sign in and API key",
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
	name: "Provider login — starting, Starting api key…",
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
	name: "Provider login — start error above the methods",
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
	name: "Provider login — info notice, hello and docs link",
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
	name: "Provider login — auth URL notice, open it",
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
	name: "Provider login — device code ABCD and Open",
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
	name: "Provider login — progress, waiting",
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
	name: "Provider login — text prompt, Enter value",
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
	name: "Provider login — secret prompt, API key",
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
	name: "Provider login — select prompt, Pick one",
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
	name: "Provider login — manual code prompt, Code",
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
	name: "Provider login — answering, Saving… disabled",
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
	name: "Provider login — prompt cancelled, Finishing sign-in…",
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
	name: "Provider login — prompt answered, Saving the key…",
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
	name: "Provider login — Anthropic connected.",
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
	name: "Provider login — API key was rejected, Try again",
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
	name: "Provider login — Cancel sign-in returns to Models",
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

export const StepUpPasswordOnly: Story = {
	name: "Step-up — Enter your password to continue.",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await waitForDialogText("step-up-dialog", "Enter your password to continue.");
	},
};

export const StepUpPasskeyAvailable: Story = {
	name: "Step-up — Use a passkey instead",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: true }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await waitForTestId("step-up-passkey");
		await waitForDialogText("step-up-dialog", "or use a passkey");
	},
};

export const StepUpBusy: Story = {
	name: "Step-up — Confirming…",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		holdBridgeMethod("verifySession");
		await fillTestId("step-up-password", "right password");
		await clickEnabledTestId("step-up-submit");
		await waitForTestIdText("step-up-submit", "Confirming…");
	},
};

export const StepUpError: Story = {
	name: "Step-up — that password was not right",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await fillTestId("step-up-password", "wrong");
		await clickEnabledTestId("step-up-submit");
		await waitForTestId("step-up-error");
		await waitForTestIdText("step-up-error", "that password was not right");
	},
};
