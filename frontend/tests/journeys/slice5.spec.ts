import { expect, test, type Page } from "@playwright/test";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

const personal = {
	name: "personal",
	title: "Personal",
	kind: "personal",
	personal: true,
	running: true,
	status: "ready",
	members: [],
};

function textEntry(id: number, text: string) {
	return {
		id,
		kind: "acornd.message",
		model: [{ content: text }],
	};
}

function conversation(id: string, title: string) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "1",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
}

function providerCatalog() {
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
				authenticated: false,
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
}

function workspaceState(conversations: ReturnType<typeof conversation>[] = []) {
	const first = conversations[0];
	return {
		workspace: personal,
		workspaces: [personal],
		conversations,
		...(first === undefined ? {} : { conversation: first }),
		providers: [],
		installDefaults: {
			model: { provider: "anthropic", modelId: "sonnet-4.5" },
			thinking: "medium",
			agent: "general",
		},
		workspaceDefaults: {},
		defaultModel: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
		},
		defaultThinking: "medium",
		defaultAgent: "general",
		agents: [{ name: "general", layer: "built-in", source: "built-in" }],
	};
}

function freshOnboardingOptions(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		kind: "tauri",
		session: { setup: true, setupCode: "K7QM-2XPD" },
		providerCatalog: providerCatalog(),
		providerAllowlist: {},
		providerState: workspaceState(),
		...overrides,
	};
}

async function openMain(page: Page): Promise<void> {
	await openApp(page);
	await expect(page.getByTestId("gateway-state")).toContainText("No gateway");
}

async function openOnboardingFromMain(page: Page) {
	const popupPromise = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Connect gateway…" }).click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByRole("heading", { name: "Connect to an install" })).toBeVisible();
	return popup;
}

async function finishOnboarding(popup: Page, testId: string): Promise<void> {
	const button = popup.getByTestId(testId);
	await expect(button).toBeVisible();
	const closed = popup.waitForEvent("close");
	const click = button.click();
	await Promise.all([
		closed,
		click.catch((error: unknown) => {
			// The fake gateway closes this popup as the final action runs. The page can close before
			// Playwright reads the click response, which is the intended outcome, not a failure.
			if (
				!(error instanceof Error) ||
				!error.message.includes("Target page, context or browser has been closed")
			) {
				throw error;
			}
		}),
	]);
	expect(popup.isClosed()).toBe(true);
}

async function connectAndClaim(
	popup: Page,
	address: string,
	code = "K7QM-2XPD",
	email = "marcelo@example.com",
	name = "Marcelo",
): Promise<void> {
	await popup.getByTestId("onboarding-connect-method-token").click();
	await popup.getByLabel("Install address").fill(address);
	await popup.getByLabel("Token or setup code").fill(code);
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByRole("heading", { name: "Claim this install" })).toBeVisible();
	await expect(popup.getByLabel("Setup code")).toHaveValue(code);
	await popup.getByLabel("Admin email").fill(email);
	await popup.getByLabel("Name").fill(name);
	await popup.getByLabel("Password").fill("fresh install password");
	await popup.getByTestId("onboarding-claim-submit").click();
}

test("fresh install claims through setup errors, skips optional steps and lands empty and blocked", async ({
	page,
}) => {
	await installFakeGateway(
		page,
		freshOnboardingOptions({
			providerCatalog: { providers: [] },
		}),
	);
	await openMain(page);
	const popup = await openOnboardingFromMain(page);
	await popup.getByTestId("onboarding-connect-method-token").click();
	await expect(popup.getByTestId("onboarding-secret")).toHaveAttribute("type", "password");

	await popup.getByLabel("Install address").fill("https://fresh.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("K7QM-2XPD");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByRole("heading", { name: "Claim this install" })).toBeVisible();
	await expect(popup.getByLabel("Setup code")).toHaveValue("K7QM-2XPD");

	await popup.getByLabel("Setup code").fill("AAAA-AAAA");
	await popup.getByLabel("Admin email").fill("marcelo@example.com");
	await popup.getByLabel("Name").fill("Marcelo");
	await popup.getByLabel("Password").fill("fresh install password");
	await popup.getByTestId("onboarding-claim-submit").click();
	await expect(popup.getByTestId("onboarding-claim-error")).toHaveText(
		"that is not this install's setup code: read it again with `acornd setup-code`",
	);

	await popup.getByLabel("Setup code").fill("K7QM-2XPD");
	await popup.getByLabel("Admin email").fill("marcelo");
	await popup.getByTestId("onboarding-claim-submit").click();
	await expect(popup.getByTestId("onboarding-claim-error")).toHaveText(
		'"marcelo" is not an email address',
	);

	await popup.getByLabel("Admin email").fill("marcelo@example.com");
	await popup.getByTestId("onboarding-claim-submit").click();
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await popup.getByRole("button", { name: "Skip" }).click();
	await expect(popup.getByRole("heading", { name: "Connect a provider" })).toBeVisible();
	await popup.getByRole("button", { name: "Skip" }).click();
	await expect(popup.getByRole("heading", { name: "Allow models" })).toBeVisible();
	await expect(popup.getByTestId("onboarding-models-empty")).toHaveText("No providers connected");
	await finishOnboarding(popup, "onboarding-models-skip");

	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "load_workspace" &&
				(call.args[0] as { workspace?: string }).workspace === "personal",
		),
	).toBe(true);
	await expect(page.getByTestId("gateway-switcher")).toContainText("fresh");
	await expect(page.getByTestId("empty-console")).toContainText("No sessions yet");
	await expect(page.getByTestId("empty-sessions")).toHaveText("No sessions yet");
	const blocked = page.getByTestId("composer-blocked");
	await expect(blocked).toContainText("No provider connected");
	await expect(blocked.getByRole("button", { name: "Connect a provider" })).toBeVisible();
	await expect(page.getByTestId("composer-input")).toBeDisabled();
});

test("complete onboarding connects a provider, allows models, sets a default and refreshes the main window", async ({
	page,
}) => {
	await installFakeGateway(
		page,
		freshOnboardingOptions({
			remote: {
				check: {
					ok: true,
					status: 200,
					detail: "the hostname answers as this acornd",
				},
			},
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
					// The answer click must land before done, even on a loaded parallel worker.
					{ delayMs: 600, event: { kind: "done", providerId: "anthropic" } },
				],
			},
		}),
	);
	await openMain(page);
	const popup = await openOnboardingFromMain(page);
	await connectAndClaim(popup, "https://fresh.example.ts.net");
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();

	await popup.getByTestId("onboarding-remote-token").fill("cf-token");
	await popup.getByTestId("onboarding-remote-preview").click();
	await expect(popup.getByTestId("onboarding-remote-zone")).toHaveValue("acornd.app");
	await popup.getByLabel("Hostname").fill("console");
	await expect(popup.getByTestId("onboarding-remote-answer")).toHaveText(
		"Answers at console.acornd.app",
	);
	await popup.getByTestId("onboarding-remote-apply").click();
	await expect(popup.getByTestId("onboarding-remote-steps")).toContainText("tunnel");
	await expect(popup.getByTestId("onboarding-remote-steps")).toContainText("dns");
	await expect(popup.getByTestId("onboarding-remote-status-hostname")).toHaveText(
		"console.acornd.app",
	);

	await expect(popup.getByTestId("onboarding-remote-enable")).toBeVisible();
	await popup.getByTestId("onboarding-remote-enable").click();
	await expect(popup.getByTestId("onboarding-remote-restarting")).toBeVisible();
	await expect(popup.getByTestId("onboarding-remote-enable")).toHaveCount(0);
	await popup.getByTestId("onboarding-remote-check").click();
	await expect(popup.getByTestId("onboarding-remote-check-result")).toContainText(
		"the hostname answers as this acornd",
	);
	await expect(popup.getByTestId("onboarding-remote-check-result")).toContainText("200");
	await expect(popup.getByTestId("onboarding-remote-check-result")).toContainText(
		"answers as acornd",
	);
	await popup.getByTestId("onboarding-remote-continue").click();

	await expect(popup.getByRole("heading", { name: "Connect a provider" })).toBeVisible();
	await expect(popup.getByTestId("onboarding-provider-connect-anthropic")).toBeVisible();
	await popup.getByTestId("onboarding-provider-connect-anthropic").click();
	await expect(popup.getByTestId("provider-login-dialog")).toBeVisible();
	await popup.getByTestId("provider-method-api_key").click();
	const keyInput = popup.getByLabel("API key");
	await expect(keyInput).toBeVisible();
	await keyInput.fill("sk-test");
	await popup.getByTestId("provider-prompt-answer").click();
	await expect(popup.getByTestId("provider-auth-done")).toHaveText("Anthropic connected.");
	await popup.getByTestId("provider-auth-close").click();
	await expect(popup.getByTestId("provider-login-dialog")).toHaveCount(0);
	await expect(popup.getByText("key on file · api_key")).toBeVisible();
	await popup.getByTestId("onboarding-provider-continue").click();

	await expect(popup.getByRole("heading", { name: "Allow models" })).toBeVisible();
	await expect(popup.getByTestId("onboarding-allow-anthropic-opus-4.5")).toBeVisible();
	await popup.getByTestId("onboarding-allow-all").click();
	await expect(popup.getByTestId("onboarding-default-model")).toHaveValue("anthropic/sonnet-4.5");
	await popup.getByTestId("onboarding-default-model").selectOption("anthropic/haiku-4.5");
	await finishOnboarding(popup, "onboarding-models-done");

	await expect(page.getByTestId("composer-blocked")).toHaveCount(0);
	await expect(page.getByTestId("composer-input")).toBeEnabled();
	await expect(page.getByTestId("model-chip")).toHaveText("haiku-4.5");
	await page.getByTestId("new-session").click();
	await expect(page.getByTestId("conversation-conv-1")).toBeVisible();
	await expect(page.getByTestId("empty-console")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "create_conversation" &&
				(call.args[0] as { workspace?: string }).workspace === "personal",
		),
	).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "load_workspace" &&
				(call.args[0] as { workspace?: string }).workspace === "personal",
		),
	).toBe(true);
});

test("already claimed shows the conflict and Sign in instead resets to connect", async ({
	page,
}) => {
	await installFakeGateway(
		page,
		freshOnboardingOptions({
			session: { setup: true, setupCode: "K7QM-2XPD", claimed: true },
			providerCatalog: { providers: [] },
		}),
	);
	await openMain(page);
	const popup = await openOnboardingFromMain(page);
	await popup.getByTestId("onboarding-connect-method-token").click();
	await popup.getByLabel("Install address").fill("https://claimed.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("K7QM-2XPD");
	await popup.getByTestId("onboarding-connect-submit").click();
	await popup.getByLabel("Admin email").fill("marcelo@example.com");
	await popup.getByLabel("Name").fill("Marcelo");
	await popup.getByLabel("Password").fill("fresh install password");
	await popup.getByTestId("onboarding-claim-submit").click();
	await expect(popup.getByTestId("onboarding-claim-error")).toHaveText(
		"this install already has an owner: sign in instead of claiming it",
	);
	await popup.getByTestId("onboarding-sign-in").click();
	await expect(popup.getByRole("heading", { name: "Connect to an install" })).toBeVisible();
	await expect(popup.getByLabel("Install address")).toHaveValue("https://claimed.example.ts.net");
	await popup.getByTestId("onboarding-connect-method-token").click();
	await expect(popup.getByLabel("Token or setup code")).toHaveValue("");
});

test("shows remote preview gateway errors inline and lets Skip continue", async ({ page }) => {
	await installFakeGateway(
		page,
		freshOnboardingOptions({
			remote: {
				previewError: "Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
			},
		}),
	);
	await openMain(page);
	const popup = await openOnboardingFromMain(page);
	await connectAndClaim(popup, "https://fresh.example.ts.net");
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await popup.getByTestId("onboarding-remote-token").fill("bad-token");
	await popup.getByTestId("onboarding-remote-preview").click();
	await expect(popup.getByTestId("onboarding-remote-error")).toHaveText(
		"Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
	);
	await popup.getByRole("button", { name: "Skip" }).click();
	await expect(popup.getByRole("heading", { name: "Connect a provider" })).toBeVisible();
});

test("shows remote apply gateway errors inline and stays on the door form", async ({ page }) => {
	await installFakeGateway(
		page,
		freshOnboardingOptions({
			remote: { applyError: "gateway: creating tunnel failed: 502" },
		}),
	);
	await openMain(page);
	const popup = await openOnboardingFromMain(page);
	await connectAndClaim(popup, "https://fresh.example.ts.net");
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await popup.getByTestId("onboarding-remote-token").fill("cf-token");
	await popup.getByTestId("onboarding-remote-preview").click();
	await expect(popup.getByTestId("onboarding-remote-zone")).toHaveValue("acornd.app");
	await popup.getByLabel("Hostname").fill("console");
	await popup.getByTestId("onboarding-remote-apply").click();
	await expect(popup.getByTestId("onboarding-remote-error")).toHaveText(
		"gateway: creating tunnel failed: 502",
	);
	await expect(popup.getByTestId("onboarding-remote-apply")).toBeVisible();
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();
});

test("claimed install token connect finishes directly from the switcher onboarding entry", async ({
	page,
}) => {
	const welcome = conversation("welcome", "Welcome");
	await installFakeGateway(page, {
		kind: "tauri",
		providerState: workspaceState([welcome]),
		entries: { "personal/welcome": [textEntry(1, "Direct transcript")] },
	});
	await openApp(page);
	await expect(page.getByTestId("gateway-state")).toContainText("No gateway");
	await page.getByTestId("gateway-switcher").click();
	const popupPromise = page.waitForEvent("popup");
	await page.getByTestId("gateway-connect-action").click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByRole("heading", { name: "Connect to an install" })).toBeVisible();
	await popup.getByTestId("onboarding-connect-method-token").click();

	await popup.getByLabel("Install address").fill("https://claimed.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("good-token");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect.poll(() => popup.isClosed()).toBe(true);

	await expect(page.getByTestId("gateway-switcher")).toContainText("claimed");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("transcript")).toContainText("Direct transcript");
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "open_window" &&
				(call.args[0] as { name?: string }).name === "onboarding",
		),
	).toBe(true);
});
