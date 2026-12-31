import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import type { FakeGatewayOptions } from "./fakeGateway";
import type { OnboardingStep } from "../onboardingData";
import {
	failBridgeMethod,
	fillField,
	holdBridgeMethod,
	onboardingCatalog,
	onboardingFixture,
	onboardingProvider,
	openClaimFromConnect,
	prepareRemoteApply,
	settleBridgeMethod,
	waitForGone,
	waitForPressed,
	waitForText,
	waitForTextInPage,
	waitForValue,
} from "./onboardingStoryData";
import { clickTestId, waitForTestId } from "./play";

const meta = {
	title: "Screens/Onboarding",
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

export const ConnectPassword: Story = {
	name: "Connect — Email and password fields",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
};

export const ConnectToken: Story = {
	name: "Connect — Install token or setup code field",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await waitForTestId("onboarding-secret");
	},
};

export const ConnectPasskey: Story = {
	name: "Connect — Passkey in browser note",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await waitForTestId("onboarding-passkey-note");
	},
};

export const ConnectPasskeyWaiting: Story = {
	name: "Connect passkey waiting — Cancel browser sign-in",
	parameters: at(
		"connect",
		onboardingFixture({
			session: { setup: false, signedIn: false },
			handoff: { pendingPolls: 500 },
			addDelayMs: 1,
		}),
	),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await clickTestId("onboarding-connect-submit");
		await waitForTestId("onboarding-passkey-waiting");
		await waitForTestId("onboarding-passkey-cancel");
	},
};

export const ConnectPasskeyCancelled: Story = {
	name: "Connect passkey cancelled — the browser sign-in was cancelled",
	parameters: at(
		"connect",
		onboardingFixture({
			session: { setup: false, signedIn: false },
			handoff: { mode: "cancelled" },
			addDelayMs: 1,
		}),
	),
	play: async () => {
		await clickTestId("onboarding-connect-method-passkey");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await clickTestId("onboarding-connect-submit");
		await waitForText("onboarding-connect-error", "the browser sign-in was cancelled");
	},
};

export const ConnectWrongPassword: Story = {
	name: "Connect error — that email address and password do not match",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await fillField("onboarding-email", "ada@example.com");
		await fillField("onboarding-password", "wrong long password");
		await clickTestId("onboarding-connect-submit");
		await waitForText(
			"onboarding-connect-error",
			"that email address and password do not match",
		);
	},
};

export const ConnectWrongToken: Story = {
	name: "Connect error — that is not this install's token",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await fillField("onboarding-address", "https://lab.example.ts.net");
		await fillField("onboarding-secret", "wrong");
		await clickTestId("onboarding-connect-submit");
		await waitForText(
			"onboarding-connect-error",
			"that is not this install's token or its setup code",
		);
	},
};

export const ConnectUnreachable: Story = {
	name: "Connect error — No answer from this address",
	parameters: at("connect", onboardingFixture({ session: { setup: false, signedIn: false } })),
	play: async () => {
		await clickTestId("onboarding-connect-method-token");
		await fillField("onboarding-address", "https://unreachable.example.ts.net");
		await fillField("onboarding-secret", "good-token");
		await clickTestId("onboarding-connect-submit");
		await waitForText("onboarding-connect-error", "No answer from this address");
	},
};

export const ConnectSetupDetected: Story = {
	name: "Connect — setup detected opens Claim with K7QM-2XPD",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await waitForTextInPage("Claim this install");
	},
};

export const ClaimForm: Story = {
	name: "Claim — Setup code, Admin email, Name and Password fields",
	parameters: at("claim", onboardingFixture({ session: { setup: true, signedIn: false } })),
};

export const ClaimWrongCode: Story = {
	name: "Claim error — that is not this install's setup code",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-code", "AAAA-AAAA");
		await fillField("onboarding-claim-email", "marcelo@example.com");
		await fillField("onboarding-claim-name", "Marcelo");
		await fillField("onboarding-claim-password", "marcelo password");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", "that is not this install's setup code");
	},
};

export const ClaimBadEmail: Story = {
	name: 'Claim error — "marcelo" is not an email address',
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-email", "marcelo");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", '"marcelo" is not an email address');
	},
};

export const ClaimAlreadyClaimed: Story = {
	name: "Claim error — already has an owner, Sign in instead",
	parameters: at(
		"connect",
		onboardingFixture({ session: { setup: true, signedIn: false, claimed: true } }),
	),
	play: async () => {
		await openClaimFromConnect();
		await fillField("onboarding-claim-email", "marcelo@example.com");
		await fillField("onboarding-claim-name", "Marcelo");
		await fillField("onboarding-claim-password", "fresh install password");
		await clickTestId("onboarding-claim-submit");
		await waitForText("onboarding-claim-error", "this install already has an owner");
		await waitForTestId("onboarding-sign-in");
	},
};

export const ClaimSignInInstead: Story = {
	name: "Sign in instead — Connect with address kept",
	parameters: at("connect", onboardingFixture({ session: { setup: true, signedIn: false } })),
	play: async () => {
		await openClaimFromConnect();
		await clickTestId("onboarding-sign-in");
		await waitForTestId("onboarding-connect-submit");
		await waitForValue("onboarding-address", "https://fresh.example.ts.net");
	},
};

export const RemoteLoading: Story = {
	name: "Remote loading — Loading…",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: { status: { configured: false } },
			overrides: { remoteStatus: { gate: "remote-loading" } },
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-loading");
	},
};

export const RemoteForm: Story = {
	name: "Remote form — Connect your Cloudflare account",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await waitForTestId("onboarding-remote-token");
		await waitForGone("onboarding-remote-loading");
		await waitForTextInPage("Connect your Cloudflare account");
	},
};

export const RemotePreview: Story = {
	name: "Remote preview — acornd.app zone, Answers at console.acornd.app",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await fillField("onboarding-remote-token", "cf-token");
		await clickTestId("onboarding-remote-preview");
		await waitForValue("onboarding-remote-zone", "acornd.app");
		await fillField("onboarding-remote-hostname", "console");
		await waitForText("onboarding-remote-answer", "Answers at console.acornd.app");
	},
};

export const RemotePreviewError: Story = {
	name: "Remote preview error — Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: { configured: false },
				previewError: "Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
			},
		}),
	),
	play: async () => {
		await fillField("onboarding-remote-token", "bad-token");
		await clickTestId("onboarding-remote-preview");
		await waitForText("onboarding-remote-error", "Cloudflare said: token lacks Account");
	},
};

export const RemoteApplyError: Story = {
	name: "Remote apply error — gateway: creating tunnel failed: 502",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: { configured: false },
				applyError: "gateway: creating tunnel failed: 502",
			},
		}),
	),
	play: async () => {
		await prepareRemoteApply();
		await clickTestId("onboarding-remote-apply");
		await waitForText("onboarding-remote-error", "gateway: creating tunnel failed: 502");
	},
};

export const RemoteApplyBusy: Story = {
	name: "Remote apply busy — Making it…",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await prepareRemoteApply();
		holdBridgeMethod("remoteApply");
		await clickTestId("onboarding-remote-apply");
		await waitForText("onboarding-remote-apply", "Making it…");
	},
};

export const RemoteConfigured: Story = {
	name: "Remote configured — console.acornd.app, the tunnel is connected",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-continue");
		await waitForTextInPage("the tunnel is connected");
	},
};

export const RemoteRestartRequired: Story = {
	name: "Remote restart required — Turn it on",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "starting",
					restartRequired: true,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-enable");
		await waitForTextInPage("Turn it on");
	},
};

export const RemoteRestarting: Story = {
	name: "Remote restarting — Restarting…",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "starting",
					restartRequired: true,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-enable");
		await clickTestId("onboarding-remote-enable");
		await waitForTestId("onboarding-remote-restarting");
		await waitForText("onboarding-remote-restarting", "Restarting…");
	},
};

export const RemoteCheckOk: Story = {
	name: "Remote check ok — answers as acornd, status 200",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
				check: {
					ok: true,
					status: 200,
					detail: "the hostname answers as this acornd",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-check");
		await clickTestId("onboarding-remote-check");
		await waitForTestId("onboarding-remote-check-result");
		await waitForText("onboarding-remote-check-result", "answers as acornd");
	},
};

export const RemoteCheckFailed: Story = {
	name: "Remote check failed — not acornd, status 302",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
				check: {
					ok: false,
					status: 302,
					detail: "the hostname still redirects to Cloudflare Access",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-check");
		await clickTestId("onboarding-remote-check");
		await waitForTestId("onboarding-remote-check-result");
		await waitForText("onboarding-remote-check-result", "not acornd");
	},
};

export const ProviderLoading: Story = {
	name: "Provider loading — Loading…",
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
	name: "Provider empty — No providers",
	parameters: at("provider", onboardingFixture({ providerCatalog: { providers: [] } })),
	play: async () => {
		await waitForTestId("onboarding-provider-empty");
		await waitForText("onboarding-provider-empty", "No providers");
	},
};

export const ProviderLoadError: Story = {
	name: "Provider error — gateway: provider catalog failed: 502, Retry",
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
	name: "Provider stream error — gateway: auth stream failed: connection reset",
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
	name: "Provider action error — gateway: status 502",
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
	name: "Provider list — Anthropic connected, OpenAI not connected",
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
	name: "Provider login dialog — Connect Anthropic",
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
	name: "Provider login prompt — API key",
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

export const ModelsLoading: Story = {
	name: "Models loading — Loading…",
	parameters: at(
		"models",
		onboardingFixture({ overrides: { providerCatalog: { gate: "models-loading" } } }),
	),
	play: async () => {
		await waitForTestId("onboarding-models-loading");
	},
};

export const ModelsLoadError: Story = {
	name: "Models load error — gateway: provider catalog failed: 502",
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
	name: "Models empty — No providers connected",
	parameters: at("models", onboardingFixture({ providerCatalog: { providers: [] } })),
	play: async () => {
		await waitForTestId("onboarding-models-empty");
		await waitForText("onboarding-models-empty", "No providers connected");
	},
};

export const ModelsNoModels: Story = {
	name: "Models no models — Anthropic shows No models",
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
	name: "Models default empty — No allowed models, switches off",
	parameters: at("models", onboardingFixture({ providerAllowlist: {} })),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-opus-4.5");
		await waitForValue("onboarding-default-model", "");
		await waitForPressed("onboarding-allow-anthropic-opus-4.5", "false");
	},
};

export const ModelsAllowSwitches: Story = {
	name: "Models allow switches — default anthropic/sonnet-4.5",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-allow-anthropic-sonnet-4.5");
		await waitForValue("onboarding-default-model", "anthropic/sonnet-4.5");
		await waitForPressed("onboarding-allow-anthropic-sonnet-4.5", "true");
		await waitForPressed("onboarding-allow-anthropic-opus-4.5", "false");
	},
};

export const ModelsAllowAll: Story = {
	name: "Models allow all — every model switch on",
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
	name: "Models action error — gateway: status 502",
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
	name: "Models saving — Saving…",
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
	name: "Models skipping — Finishing…",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-models-skip");
		holdBridgeMethod("closeWindow");
		await clickTestId("onboarding-models-skip");
		await waitForText("onboarding-models-skip", "Finishing…");
	},
};

export const ConnectedFinished: Story = {
	name: "Connected — onboarding finished, Done",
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
	name: "Connected close error — gateway: status 502",
	parameters: at("models", onboardingFixture()),
	play: async () => {
		await waitForTestId("onboarding-models-skip");
		failBridgeMethod("closeWindow", "gateway: status 502");
		await clickTestId("onboarding-models-skip");
		await waitForTestId("onboarding-finish-error");
		await waitForText("onboarding-finish-error", "gateway: status 502");
	},
};
