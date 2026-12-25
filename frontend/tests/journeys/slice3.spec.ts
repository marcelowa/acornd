import { expect, test } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	releaseFakeGate,
	type FakeGatewayOptions,
} from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function makeCatalog() {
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

function makeState() {
	return {
		workspace: {
			name: "personal",
			title: "Personal",
			kind: "personal",
			personal: true,
			running: true,
			status: "ready",
			members: [],
		},
		workspaces: [],
		conversations: [],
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
		agents: [
			{ name: "general", layer: "built-in", source: "built-in" },
			{ name: "reviewer", layer: "global", source: "agents/reviewer.md" },
			{ name: "tester", layer: "workspace", source: ".acornd/agents/tester.md" },
		],
		providers: [],
	};
}

async function openSettings(page: Parameters<typeof openApp>[0], options: FakeGatewayOptions = {}) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"], openai: ["gpt-5.2"] },
		providerState: makeState(),
		...options,
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
}

test("lists unfiltered models, edits the allowlist, allows all and persists", async ({ page }) => {
	await openSettings(page);
	await expect(page.getByTestId("default-model-select")).toBeVisible();
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await expect(page.getByTestId("provider-select-anthropic")).toContainText("1/3");
	await expect(page.getByTestId("provider-select-anthropic")).toContainText("not connected");
	await expect(page.getByTestId("provider-select-openai")).toContainText("1/1");
	await expect(page.getByTestId("provider-select-openai")).toContainText("key on file · api_key");
	await expect(page.getByTestId("provider-select-local")).toContainText("0/1");
	await expect(page.locator(".mhead2")).toContainText("Anthropic");
	await expect(page.locator(".mhead2")).toContainText("not connected");
	await expect(page.locator(".mhead2")).toContainText("3 models · 1 allowed");
	await expect(page.getByText("opus-4.5")).toBeVisible();
	await expect(page.getByText("200k").first()).toBeVisible();

	await page.getByLabel("Allow haiku-4.5").click();
	await expect(page.locator(".mhead2")).toContainText("3 models · 2 allowed");
	let calls = await fakeGatewayCalls(page);
	let allowCalls = calls.filter((call) => call.method === "set_provider_allowlist");
	expect(allowCalls.at(-1)?.args[0]).toMatchObject({
		provider: "anthropic",
		models: ["sonnet-4.5", "haiku-4.5"],
	});
	expect(
		calls.filter((call) => call.method === "provider_catalog").length,
	).toBeGreaterThanOrEqual(2);

	await page.getByTestId("allow-all-models").click();
	await expect(page.locator(".mhead2")).toContainText("3 models · 3 allowed");

	await page.getByTestId("provider-select-all").click();
	await expect(page.locator(".mhead2")).toContainText("All providers");
	await expect(page.getByText("4 allowed", { exact: true })).toBeVisible();
	await expect(page.getByText("—").first()).toBeVisible();
	await page.getByTestId("allow-all-models").click();
	await expect(page.getByText("5 allowed", { exact: true })).toBeVisible();
	calls = await fakeGatewayCalls(page);
	allowCalls = calls.filter((call) => call.method === "set_provider_allowlist");
	expect(
		allowCalls.slice(-3).map((call) => (call.args[0] as { provider?: string }).provider),
	).toEqual(["anthropic", "openai", "local"]);

	await page.getByTestId("provider-select-local").click();
	await expect(page.getByTestId("provider-connect")).toBeDisabled();
	await page.getByRole("button", { name: "Defaults" }).click();
	await expect(page.getByText("5 models · 3 providers")).toBeVisible();

	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("default-model-select")).toBeVisible();
	await expect(page.getByText("5 models · 3 providers")).toBeVisible();
	await expect(
		page.getByTestId("default-model-select").locator('option[value="local/faux-1"]'),
	).toHaveCount(1);
});

test("refreshes providers and signs out", async ({ page }) => {
	await openSettings(page);
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-select-openai").click();
	await expect(page.locator(".mhead2")).toContainText("OpenAI");
	await expect(page.locator(".mhead2")).toContainText("authenticated");
	await expect(page.getByTestId("provider-sign-out")).toBeVisible();

	await page.getByTestId("providers-refresh").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "refresh_providers")
					.length,
		)
		.toBe(1);
	await expect(page.getByTestId("provider-sign-out")).toBeVisible();

	await page.getByTestId("provider-sign-out").click();
	await expect(page.getByTestId("provider-sign-out-confirm")).toBeVisible();
	await page.getByTestId("provider-sign-out-cancel").click();
	await expect(page.getByTestId("provider-sign-out")).toBeVisible();
	await page.getByTestId("provider-sign-out").click();
	await page.getByTestId("provider-sign-out-confirm").click();
	await expect(page.locator(".mhead2")).toContainText("not connected");
	await expect(page.getByTestId("provider-sign-out")).toHaveCount(0);
	await expect(page.getByTestId("provider-connect")).toBeVisible();
	await expect(page.getByText("gpt-5.2")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "provider_logout" &&
				(call.args[0] as { providerId?: string }).providerId === "openai",
		),
	).toBe(true);
});

test("answers an API key prompt, completes login and reloads authenticated state", async ({
	page,
}) => {
	await openSettings(page, {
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
				{ delayMs: 600, event: { kind: "done", providerId: "anthropic" } },
			],
		},
	});
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-connect").click();
	await expect(page.getByTestId("provider-login-dialog")).toBeVisible();
	await expect(page.getByTestId("provider-method-api_key")).toBeVisible();
	await expect(page.getByTestId("provider-method-oauth")).toBeVisible();
	await page.getByTestId("provider-method-api_key").click();
	const input = page.getByLabel("API key");
	await expect(input).toBeVisible();
	await expect(input).toHaveAttribute("type", "password");
	await input.fill("sk-test");
	await page.getByTestId("provider-prompt-answer").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "answer_provider_auth"),
		)
		.toBe(true);
	let calls = await fakeGatewayCalls(page);
	const answers = calls.filter((call) => call.method === "answer_provider_auth");
	expect(answers.at(-1)?.args[0]).toMatchObject({
		workspace: "personal",
		authId: "auth-1",
		promptId: "p1",
		value: "sk-test",
		cancelled: false,
	});

	await expect(page.getByTestId("provider-auth-done")).toHaveText("Anthropic connected.", {
		timeout: 3000,
	});
	await page.getByTestId("provider-auth-close").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);
	await expect(page.locator(".mhead2")).toContainText("authenticated");
	await expect(page.getByTestId("provider-sign-out")).toBeVisible();
	await expect(page.getByTestId("provider-select-anthropic")).toContainText(
		"key on file · api_key",
	);
	calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "start_provider_login" &&
				(call.args[0] as { providerId?: string; authType?: string }).providerId ===
					"anthropic" &&
				(call.args[0] as { authType?: string }).authType === "api_key",
		),
	).toBe(true);
	expect(calls.filter((call) => call.method === "subscribe_provider_auth")).toHaveLength(1);
});

test("shows an OAuth device code and opens auth URLs", async ({ page }) => {
	await openSettings(page, {
		providerAuthScripts: {
			"anthropic:oauth": [
				{
					immediate: true,
					event: {
						kind: "auth_url",
						url: "https://auth.example/login",
						instructions: "Sign in",
					},
				},
				{
					delayMs: 30,
					event: {
						kind: "device_code",
						userCode: "ABCD-1234",
						verificationUri: "https://device.example/verify",
					},
				},
				{ delayMs: 60, event: { kind: "progress", message: "Waiting for approval" } },
			],
		},
	});
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-connect").click();
	await page.getByTestId("provider-method-oauth").click();
	await expect(page.getByTestId("provider-auth-notice-url")).toContainText(
		"https://auth.example/login",
	);
	const codeNotice = page.getByTestId("provider-auth-notice-code");
	await expect(codeNotice).toContainText("ABCD-1234");
	await expect(codeNotice).toContainText("https://device.example/verify");
	await expect(page.getByTestId("provider-auth-status")).toHaveText("Waiting for approval", {
		timeout: 2000,
	});

	await codeNotice.getByRole("button", { name: "Open" }).click();
	await page
		.getByTestId("provider-auth-notice-url")
		.getByRole("button", { name: "Open" })
		.click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "open_url").length,
		)
		.toBe(2);
	let calls = await fakeGatewayCalls(page);
	const urls = calls
		.filter((call) => call.method === "open_url")
		.map((call) => (call.args[0] as { url?: string }).url);
	expect(urls).toEqual(["https://device.example/verify", "https://auth.example/login"]);

	await page.getByTestId("provider-cancel-flow").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);
	calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "cancel_provider_auth" &&
				(call.args[0] as { workspace?: string; authId?: string }).workspace ===
					"personal" &&
				(call.args[0] as { authId?: string }).authId === "auth-1",
		),
	).toBe(true);
});

test("answers select prompts, cancels a prompt, and cancels the flow", async ({ page }) => {
	await openSettings(page, {
		providerAuthScripts: {
			"anthropic:api_key": [
				{
					immediate: true,
					event: {
						kind: "prompt",
						promptId: "p1",
						promptType: "select",
						message: "Pick one",
						options: [
							{ id: "one", label: "Choice one", description: "first" },
							{ id: "two", label: "Choice two" },
						],
					},
				},
				{
					delayMs: 250,
					event: {
						kind: "prompt",
						promptId: "p2",
						promptType: "text",
						message: "Enter value",
						placeholder: "value",
					},
				},
			],
		},
	});
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-connect").click();
	await page.getByTestId("provider-method-api_key").click();
	await expect(page.getByTestId("provider-prompt-option-one")).toContainText("Choice one");
	await page.getByTestId("provider-prompt-option-one").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "answer_provider_auth" &&
					(call.args[0] as { promptId?: string; value?: string; cancelled?: boolean })
						.promptId === "p1" &&
					(call.args[0] as { value?: string }).value === "one" &&
					(call.args[0] as { cancelled?: boolean }).cancelled === false,
			),
		)
		.toBe(true);
	const secondInput = page.getByLabel("Enter value");
	await expect(secondInput).toBeVisible({ timeout: 2000 });
	await page.getByTestId("provider-prompt-cancel").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "answer_provider_auth" &&
					(call.args[0] as { promptId?: string; cancelled?: boolean }).promptId ===
						"p2" &&
					(call.args[0] as { cancelled?: boolean }).cancelled === true,
			),
		)
		.toBe(true);
	await expect(secondInput).toHaveCount(0);
	await page.getByTestId("provider-cancel-flow").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "cancel_provider_auth")).toBe(true);
});

test("shows provider auth and stream error sentences", async ({ page }) => {
	await openSettings(page, {
		providerAuthScripts: {
			"anthropic:api_key": [
				{
					immediate: true,
					event: { kind: "error", message: "gateway: API key was rejected" },
				},
			],
			"anthropic:oauth": [
				{ delayMs: 30, streamError: "gateway: auth stream failed: connection reset" },
			],
		},
	});
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-connect").click();
	await page.getByTestId("provider-method-api_key").click();
	await expect(page.getByTestId("provider-auth-error")).toHaveText(
		"gateway: API key was rejected",
	);
	await page.getByTestId("provider-auth-close").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);

	await page.getByTestId("provider-connect").click();
	await page.getByTestId("provider-method-oauth").click();
	await expect(page.getByTestId("provider-auth-error")).toHaveText(
		"gateway: auth stream failed: connection reset",
		{ timeout: 2000 },
	);
	await page.getByTestId("provider-auth-close").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);
});

test("changes real install defaults and filters thinking levels by model", async ({ page }) => {
	await openSettings(page, {
		providerAllowlist: {
			anthropic: ["sonnet-4.5", "haiku-4.5"],
			openai: ["gpt-5.2"],
		},
	});
	const select = page.getByTestId("default-model-select");
	await expect(select).toBeVisible();
	await expect(select).toHaveValue("anthropic/sonnet-4.5");
	const values = await select
		.locator("option")
		.evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
	expect(values).toEqual(["anthropic/sonnet-4.5", "anthropic/haiku-4.5", "openai/gpt-5.2"]);
	await expect(page.getByTestId("default-thinking-medium")).toHaveClass(/\bon\b/);
	await expect(page.getByText("sonnet-4.5 · medium · general")).toBeVisible();
	await expect(page.getByText("inherit")).toBeVisible();
	await expect(page.getByText("pinned per session")).toBeVisible();
	await expect(page.getByText("3 models · 2 providers")).toBeVisible();

	await select.selectOption("openai/gpt-5.2");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_install_default_model" &&
					(call.args[0] as { provider?: string; modelId?: string }).provider ===
						"openai" &&
					(call.args[0] as { modelId?: string }).modelId === "gpt-5.2",
			),
		)
		.toBe(true);
	await expect(select).toHaveValue("openai/gpt-5.2");
	await expect(page.getByText("gpt-5.2 · medium · general")).toBeVisible();

	await page.getByTestId("default-thinking-high").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_install_default_thinking" &&
					(call.args[0] as { level?: string }).level === "high",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("default-thinking-high")).toHaveClass(/\bon\b/);
	await expect(page.getByText("gpt-5.2 · high · general")).toBeVisible();

	const agentSelect = page.getByTestId("default-agent-select");
	await agentSelect.selectOption("reviewer");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_install_default_agent" &&
					(call.args[0] as { definition?: string }).definition === "reviewer",
			),
		)
		.toBe(true);
	await expect(agentSelect).toHaveValue("reviewer");
	await expect(page.getByText("gpt-5.2 · high · reviewer")).toBeVisible();

	await select.selectOption("anthropic/haiku-4.5");
	await expect(select).toHaveValue("anthropic/haiku-4.5");
	await expect(page.getByTestId("default-thinking-high")).toHaveCount(0);
	await expect(page.getByTestId("default-thinking-medium")).toBeVisible();
});

test("shows no allowed models and enables defaults after allowing one", async ({ page }) => {
	await openSettings(page, { providerAllowlist: {} });
	const select = page.getByTestId("default-model-select");
	await expect(select).toBeVisible();
	await expect(select).toBeDisabled();
	await expect(select).toContainText("No allowed models");
	await expect(page.getByTestId("default-thinking-off")).toBeDisabled();
	await expect(page.getByText("0 models · 0 providers")).toBeVisible();

	await page.getByRole("button", { name: /Models & providers/ }).click();
	await expect(page.locator(".mhead2")).toContainText("3 models · 0 allowed");
	await expect(page.getByText("opus-4.5")).toBeVisible();
	await page.getByLabel("Allow sonnet-4.5").click();
	await expect(page.locator(".mhead2")).toContainText("3 models · 1 allowed");
	await page.getByRole("button", { name: "Defaults" }).click();
	await expect(select).toBeEnabled();
	await expect(select).toHaveValue("anthropic/sonnet-4.5");
	await expect(page.getByText("1 models · 1 providers")).toBeVisible();
});

test("shows loading and provider catalog error with Retry", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: makeState(),
		gates: ["provider_catalog"],
		providerErrors: { catalog: "gateway: provider catalog failed: 502" },
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("settings-loading")).toBeVisible();
	await releaseFakeGate(page, "provider_catalog");
	await expect(page.getByTestId("settings-error")).toContainText(
		"gateway: provider catalog failed: 502",
	);
	await page.getByTestId("settings-retry").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "provider_catalog")
					.length,
		)
		.toBe(2);
	await releaseFakeGate(page, "provider_catalog");
	await expect(page.getByTestId("settings-error")).toContainText(
		"gateway: provider catalog failed: 502",
	);
});
