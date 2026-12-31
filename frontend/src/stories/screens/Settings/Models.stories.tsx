import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { ProviderAuthEvent } from "../../../bridge";
import { parseProviderAuthEvent } from "../../../providerData";
import type { FakeGatewayOptions, FakeProviderAuthScript } from "../../../storybook/fakeGateway";
import { consoleFixture, wireFixtures } from "../../../storybook/fixtures";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";

const MODELS_ROUTE = "/settings/models?workspace=home&view=settings";

interface CatalogModel {
	id: string;
	name: string;
	contextWindow?: number;
	thinkingLevels?: string[];
}

interface CatalogProvider {
	id: string;
	name: string;
	authenticated: boolean;
	authType?: string;
	source?: string;
	authTypes: string[];
	models: CatalogModel[];
}

// Provider catalog shape and values from frontend/tests/journeys/slice3.spec.ts, which is the
// existing fake for the Models & providers pane. The wire state fixture has one provider; this
// catalog adds the not-connected, authenticated and model-less providers the pane has to show.
function providerCatalog(): { providers: CatalogProvider[] } {
	return {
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
			{
				id: "local",
				name: "Local",
				authenticated: false,
				authTypes: [],
				models: [{ id: "faux-1", name: "faux-1" }],
			},
		],
	};
}

const baseAllowlist: Record<string, string[]> = {
	anthropic: ["sonnet-4.5"],
	openai: ["gpt-5.2"],
};

function modelsFixture(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		...consoleFixture(),
		providerCatalog: providerCatalog(),
		providerAllowlist: { ...baseAllowlist },
		...overrides,
	};
}

function storybook(fixture: FakeGatewayOptions) {
	return { storybook: { fixture, route: MODELS_ROUTE, workspace: "home" } };
}

function frameEvent(name: string): ProviderAuthEvent {
	const frame = wireFixtures.frames[name];
	const raw =
		typeof frame === "object" && frame !== null && "event" in frame
			? (frame as { event?: unknown }).event
			: undefined;
	const event = parseProviderAuthEvent(raw);
	if (event === null) throw new Error(`frame fixture ${name} has no provider auth event`);
	return event;
}

function immediate(event: ProviderAuthEvent): FakeProviderAuthScript {
	return { immediate: true, event };
}

const secretPrompt: ProviderAuthEvent = {
	kind: "prompt",
	promptId: "p1",
	promptType: "secret",
	message: "API key",
	placeholder: "sk-...",
};

const textPrompt: ProviderAuthEvent = {
	kind: "prompt",
	promptId: "p1",
	promptType: "text",
	message: "Enter value",
	placeholder: "value",
};

const manualCodePrompt: ProviderAuthEvent = {
	kind: "prompt",
	promptId: "p1",
	promptType: "manual_code",
	message: "Enter value",
	placeholder: "code",
};

function waitFor(check: () => boolean, message: string, timeoutMs = 3000): Promise<void> {
	if (check()) return Promise.resolve();
	const started = Date.now();
	return new Promise((resolve, reject) => {
		const tick = (): void => {
			if (check()) {
				resolve();
				return;
			}
			if (Date.now() - started > timeoutMs) {
				reject(new Error(message));
				return;
			}
			window.requestAnimationFrame(tick);
		};
		window.requestAnimationFrame(tick);
	});
}

function waitForText(text: string): Promise<void> {
	return waitFor(
		() => (document.body.textContent ?? "").includes(text),
		`page did not show "${text}"`,
	);
}

function waitForTestIdText(testId: string, text: string): Promise<void> {
	return waitFor(
		() => (findTestId(testId)?.textContent ?? "").includes(text),
		`data-testid="${testId}" did not show "${text}"`,
	);
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function fillTestId(testId: string, value: string): Promise<void> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement)) throw new Error(`${testId} is not an input`);
	setInputValue(element, value);
}

async function fillModelFilter(value: string): Promise<void> {
	await waitForTestId("provider-select-anthropic");
	const input = document.querySelector('input[aria-label="Filter models"]');
	if (!(input instanceof HTMLInputElement)) throw new Error("model filter input is missing");
	setInputValue(input, value);
}

async function waitForModelsPane(): Promise<void> {
	await waitForTestId("provider-select-anthropic");
}

async function openAnthropicLogin(): Promise<void> {
	await waitForModelsPane();
	await clickTestId("provider-connect");
	await waitForTestId("provider-login-dialog");
}

async function chooseMethod(method: "api_key" | "oauth"): Promise<void> {
	await clickTestId(`provider-method-${method}`);
}

/** Keep a fake bridge call pending so the real dialog's in-flight state stays on screen. */
function holdBridgeCall(method: "startProviderLogin" | "answerProviderAuth"): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("the fake bridge is not installed");
	const pending = (): Promise<never> => new Promise<never>(() => undefined);
	if (method === "startProviderLogin") bridge.startProviderLogin = pending;
	else bridge.answerProviderAuth = pending;
}

const meta = {
	title: "Screens/Settings/Models",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
	name: "Models: Loading — progress bar and skeleton",
	parameters: storybook(
		modelsFixture({
			overrides: { providerCatalog: { gate: "provider_catalog" } },
		}),
	),
	play: async () => {
		await waitForTestId("settings-loading");
	},
};

export const CatalogError: Story = {
	name: "Models: Error — gateway: provider catalog failed: 502, Retry",
	parameters: storybook(
		modelsFixture({
			providerErrors: { catalog: "gateway: provider catalog failed: 502" },
		}),
	),
	play: async () => {
		await waitForTestId("settings-error");
	},
};

export const ActionError: Story = {
	name: "Models: Action error — only its admin may do it, Dismiss",
	parameters: storybook(
		modelsFixture({
			providerErrors: {
				setAllowlist: "this is the install's own business, and only its admin may do it",
			},
		}),
	),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("allow-anthropic-haiku-4.5");
		await waitForTestId("settings-action-error");
	},
};

export const AuthStreamError: Story = {
	name: "Models: Auth stream error — gateway: auth stream failed: connection reset",
	parameters: storybook(
		modelsFixture({
			providerErrors: { subscribe: "gateway: auth stream failed: connection reset" },
		}),
	),
	play: async () => {
		await waitForTestId("settings-auth-stream-error");
	},
};

export const ProvidersEmpty: Story = {
	name: "Models: Providers empty — no provider rows, No models",
	parameters: storybook(
		modelsFixture({
			providerCatalog: { providers: [] },
			providerAllowlist: {},
		}),
	),
	play: async () => {
		await waitForTestId("provider-select-all");
		await waitForText("No models");
	},
};

export const NoModels: Story = {
	name: "Models: No models — Anthropic has 0 models",
	parameters: storybook(
		modelsFixture({
			providerCatalog: {
				providers: providerCatalog().providers.map((provider) =>
					provider.id === "anthropic" ? { ...provider, models: [] } : provider,
				),
			},
			providerAllowlist: {},
		}),
	),
	play: async () => {
		await waitForText("0 models · 0 allowed");
		await waitForText("No models");
	},
};

export const ProviderSearchNoMatch: Story = {
	name: "Models: Provider search no match — No provider matches.",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await fillTestId("provider-search", "zzz");
		await waitForText("No provider matches.");
	},
};

export const ModelFilterNoMatch: Story = {
	name: "Models: Model filter no match — zzz leaves No models",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await fillModelFilter("zzz");
		await waitFor(() => {
			const input = document.querySelector('input[aria-label="Filter models"]');
			return input instanceof HTMLInputElement && input.value === "zzz";
		}, "model filter did not show zzz");
		await waitForText("No models");
	},
};

export const AllProviders: Story = {
	name: "Models: All providers — allowlist table across providers",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("provider-select-all");
		await waitForText("Allowed 2");
	},
};

export const ProviderNotConnected: Story = {
	name: "Models: Provider not connected — Anthropic, Connect",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForTestId("provider-connect");
		await waitForText("not connected");
	},
};

export const AuthenticatedProvider: Story = {
	name: "Models: Authenticated provider — OpenAI, key on file, Sign out",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("provider-select-openai");
		await waitForTestId("provider-sign-out");
		await waitForText("key on file · api_key");
	},
};

export const SignOutConfirmation: Story = {
	name: "Models: Sign-out confirmation — Forget key and Keep",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("provider-select-openai");
		await waitForTestId("provider-sign-out");
		await clickTestId("provider-sign-out");
		await waitForTestId("provider-sign-out-confirm");
		await waitForTestId("provider-sign-out-cancel");
	},
};

export const AllowlistEmpty: Story = {
	name: "Models: Allowlist empty — 0 allowed, all switches off",
	parameters: storybook(
		modelsFixture({
			providerAllowlist: {},
		}),
	),
	play: async () => {
		await waitForModelsPane();
		await waitForText("Allowed 0");
	},
};

export const AllowModel: Story = {
	name: "Models: Allow model — haiku allowed, 2 allowed",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("allow-anthropic-haiku-4.5");
		await waitForText("Allowed 2");
	},
};

export const AllowAll: Story = {
	name: "Models: Allow all — Anthropic 3 models allowed",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("allow-all-models");
		await waitForText("Allowed 3");
	},
};

export const AllowAllProviders: Story = {
	name: "Models: Allow all providers — 5 models allowed",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("provider-select-all");
		await waitForText("Allowed 2");
		await clickTestId("allow-all-models");
		await waitForText("Allowed 5");
	},
};

export const LoginMethodPicker: Story = {
	name: "Login: Method picker — API key and Sign in, Cancel",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await openAnthropicLogin();
		await waitForTestId("provider-method-api_key");
		await waitForTestId("provider-method-oauth");
	},
};

export const LoginStarting: Story = {
	name: "Login: Starting — Starting api key…",
	parameters: storybook(modelsFixture()),
	play: async () => {
		await openAnthropicLogin();
		await waitForTestId("provider-method-api_key");
		holdBridgeCall("startProviderLogin");
		await chooseMethod("api_key");
		await waitForTestId("provider-starting");
		await waitForText("Starting api key…");
	},
};

export const LoginStartError: Story = {
	name: "Login: Start error — no such provider",
	parameters: storybook(
		modelsFixture({
			providerStartErrors: { anthropic: "no such provider" },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestId("provider-start-error");
		await waitForText("no such provider");
	},
};

export const LoginInfoNotice: Story = {
	name: "Login: Info notice — hello, docs link",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:api_key": [immediate(frameEvent("auth_info"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestId("provider-auth-notice-info");
		await waitForText("hello");
	},
};

export const LoginAuthUrl: Story = {
	name: "Login: Auth URL — open it, https://example.com/login",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:oauth": [immediate(frameEvent("auth_auth_url"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("oauth");
		await waitForTestId("provider-auth-notice-url");
		await waitForText("https://example.com/login");
	},
};

export const LoginDeviceCode: Story = {
	name: "Login: Device code — ABCD, https://example.com/device",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:oauth": [immediate(frameEvent("auth_device_code"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("oauth");
		await waitForTestId("provider-auth-notice-code");
		await waitForText("ABCD");
		await waitForText("https://example.com/device");
	},
};

export const LoginProgress: Story = {
	name: "Login: Progress — waiting",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:oauth": [immediate(frameEvent("auth_progress"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("oauth");
		await waitForTestIdText("provider-auth-status", "waiting");
	},
};

export const LoginPromptText: Story = {
	name: "Login: Prompt text — Enter value, value placeholder",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:api_key": [immediate(textPrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		const input = await waitForTestId("provider-auth-input");
		if (!(input instanceof HTMLInputElement)) throw new Error("text prompt is not an input");
		if (input.placeholder !== "value") throw new Error("text prompt placeholder is not value");
	},
};

export const LoginPromptSecret: Story = {
	name: "Login: Prompt secret — API key, sk-... placeholder",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:api_key": [immediate(secretPrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		const input = await waitForTestId("provider-auth-input");
		if (!(input instanceof HTMLInputElement)) throw new Error("secret prompt is not an input");
		if (input.type !== "password") throw new Error("secret prompt is not masked");
		await waitForText("API key");
		await waitForTestId("provider-prompt-answer");
	},
};

export const LoginPromptSelect: Story = {
	name: "Login: Prompt select — Pick one, Choice A",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:api_key": [immediate(frameEvent("auth_prompt"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestId("provider-prompt-option-a");
		await waitForText("Pick one");
	},
};

export const LoginPromptManualCode: Story = {
	name: "Login: Prompt manual code — Enter value, code placeholder",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:api_key": [immediate(manualCodePrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		const input = await waitForTestId("provider-auth-input");
		if (!(input instanceof HTMLInputElement))
			throw new Error("manual code prompt is not an input");
		if (input.type !== "password") throw new Error("manual code prompt is not masked");
		if (input.placeholder !== "code") throw new Error("manual code placeholder is not code");
	},
};

export const LoginPromptAnswering: Story = {
	name: "Login: Prompt answering — Checking…",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:api_key": [immediate(textPrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestId("provider-auth-input");
		holdBridgeCall("answerProviderAuth");
		await clickTestId("provider-prompt-answer");
		await waitForTestIdText("provider-prompt-answer", "Checking…");
	},
};

export const LoginPromptCancelled: Story = {
	name: "Login: Prompt cancelled — Saving the key…",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:api_key": [immediate(textPrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestId("provider-auth-input");
		await clickTestId("provider-prompt-cancel");
		await waitForTestIdText("provider-auth-status", "Saving the key…");
	},
};

export const LoginPromptAnswered: Story = {
	name: "Login: Prompt answered — Finishing sign-in…",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: { "anthropic:oauth": [immediate(textPrompt)] },
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("oauth");
		await waitForTestId("provider-auth-input");
		await fillTestId("provider-auth-input", "value");
		await clickTestId("provider-prompt-answer");
		await waitForTestIdText("provider-auth-status", "Finishing sign-in…");
	},
};

export const LoginOutcomeSuccess: Story = {
	name: "Login: Outcome success — Anthropic connected.",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:api_key": [immediate(frameEvent("auth_done"))],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestIdText("provider-auth-done", "Anthropic connected.");
		await waitForTestId("provider-auth-close");
	},
};

export const LoginOutcomeError: Story = {
	name: "Login: Outcome error — gateway: API key was rejected, Try again",
	parameters: storybook(
		modelsFixture({
			providerAuthScripts: {
				"anthropic:api_key": [
					immediate({ kind: "error", message: "gateway: API key was rejected" }),
				],
			},
		}),
	),
	play: async () => {
		await openAnthropicLogin();
		await chooseMethod("api_key");
		await waitForTestIdText("provider-auth-error", "gateway: API key was rejected");
		await waitForTestId("provider-auth-retry");
	},
};

export const LoginSingleMethodAutoStart: Story = {
	name: "Login: Single-method auto-start — OpenAI API key prompt",
	parameters: storybook(
		modelsFixture({
			providerCatalog: {
				providers: providerCatalog().providers.map((provider) => {
					if (provider.id !== "openai") return provider;
					const { authType: _authType, source: _source, ...rest } = provider;
					return { ...rest, authenticated: false };
				}),
			},
			providerAllowlist: {},
			providerAuthScripts: {
				"openai:api_key": [immediate(secretPrompt)],
			},
		}),
	),
	play: async () => {
		await waitForModelsPane();
		await clickTestId("provider-select-openai");
		await waitForTestId("provider-connect");
		await clickTestId("provider-connect");
		await waitForTestId("provider-login-dialog");
		await waitForTestId("provider-auth-input");
		await waitForText("Connect OpenAI");
	},
};
