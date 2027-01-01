import { expect, test, type Page } from "@playwright/test";
import type {
	GatewayInfo,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
} from "../../src/bridge";
import { defaultHostCapabilities } from "../../src/capabilities";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function makeCatalog(authenticated = true) {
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
				authenticated,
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

function makeDefaults(overrides: Record<string, unknown> = {}) {
	return {
		workspaceDefaults: {},
		installDefaults: {
			model: { provider: "anthropic", modelId: "sonnet-4.5" },
			thinking: "medium",
			agent: "general",
		},
		defaultModel: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
		},
		defaultThinking: "medium",
		defaultAgent: "general",
		defaultsOrigin: { model: "install", thinking: "install", agent: "install" },
		defaults: [],
		agents: [
			{
				name: "general",
				description: "The agent every conversation has.",
				source: "built-in",
				layer: "built-in",
			},
			{
				name: "reviewer",
				description: "Reads a diff and writes notes, never edits.",
				source: "agents/reviewer.md",
				layer: "global",
			},
		],
		skills: [],
		admin: true,
		role: "owner",
		can: { makeRoom: true },
		...overrides,
	};
}

function makeState(defaults: Record<string, unknown> = makeDefaults()) {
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
		providers: [],
		...defaults,
	};
}

async function openSettings(
	page: Page,
	options: FakeGatewayOptions = {},
	path = "/?view=settings",
) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: makeCatalog(),
		providerAllowlist: {
			anthropic: ["sonnet-4.5", "haiku-4.5"],
			openai: ["gpt-5.2"],
		},
		providerState: makeState(),
		...options,
	});
	await openApp(page, path);
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

async function installClipboard(page: Page): Promise<void> {
	await page.evaluate(() => {
		const copied: string[] = [];
		(window as unknown as { __copied?: string[] }).__copied = copied;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copied.push(text);
				},
			},
		});
	});
}

async function copiedText(page: Page): Promise<string[]> {
	return await page.evaluate(() => (window as unknown as { __copied?: string[] }).__copied ?? []);
}

test("settings scope every workspace call to the active non-personal workspace, wide and compact", async ({
	page,
}) => {
	await openSettings(page, {}, "/?view=settings&workspace=acornd");
	await page.getByRole("button", { name: /Agents/ }).click();
	await expect(page.getByTestId("agent-row-general")).toBeVisible();
	expect(
		(await callsWith(page, "workspace_agents")).some(
			(call) => (call.args[0] as { workspace?: string }).workspace === "acornd",
		),
	).toBe(true);

	await page.getByRole("button", { name: /Secrets/ }).click();
	await expect(page.getByTestId("secret-add")).toBeVisible();
	expect(
		(await callsWith(page, "list_secrets")).some(
			(call) => (call.args[0] as { workspace?: string }).workspace === "acornd",
		),
	).toBe(true);

	await page.getByRole("button", { name: /Defaults/ }).click();
	await page.getByTestId("workspace-default-model").selectOption("openai/gpt-5.2");
	await expect
		.poll(async () =>
			(await callsWith(page, "set_workspace_default_model")).some(
				(call) =>
					(call.args[0] as { workspace?: string; provider?: string }).workspace ===
						"acornd" && (call.args[0] as { provider?: string }).provider === "openai",
			),
		)
		.toBe(true);

	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"], openai: ["gpt-5.2"] },
		providerState: makeState(),
	});
	await openApp(page, "/?view=settings&workspace=acornd");
	await expect(page.getByTestId("settings-pane-secrets")).toBeVisible();
	await page.getByTestId("settings-pane-secrets").click();
	await expect(page.getByTestId("secret-add")).toBeVisible();
	expect(
		(await callsWith(page, "list_secrets")).some(
			(call) => (call.args[0] as { workspace?: string }).workspace === "acornd",
		),
	).toBe(true);
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-defaults").click();
	await expect(page.getByTestId("defaults-effective-model")).toBeVisible();
	await page.getByTestId("workspace-default-thinking-high").click();
	await expect
		.poll(async () =>
			(await callsWith(page, "set_workspace_default_thinking")).some(
				(call) =>
					(call.args[0] as { workspace?: string; level?: string }).workspace ===
						"acornd" && (call.args[0] as { level?: string }).level === "high",
			),
		)
		.toBe(true);
});

test("people tab is admin-only, the empty book names the claim command and models use catalog checkboxes", async ({
	page,
}) => {
	await openSettings(page, {
		providerState: makeState(makeDefaults({ admin: false })),
	});
	await expect(page.getByRole("button", { name: /People/ })).toHaveCount(0);
	await page.getByRole("button", { name: /Updates/ }).click();
	await expect(page.getByTestId("update-status")).toBeVisible();

	await page.setViewportSize({ width: 1200, height: 780 });
	await openSettings(page, {
		slice8: { people: [] },
	});
	await page.getByRole("button", { name: /People/ }).click();
	await expect(page.getByTestId("people-empty")).toContainText(
		"acornd people claim you@example.com",
	);

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"], openai: ["gpt-5.2"] },
		providerState: makeState(),
	});
	await openApp(page, "/?view=settings");
	await page.getByRole("button", { name: /People/ }).click();
	const adminRow = page.getByTestId("person-row-marcelo@waisman.dev");
	await expect(adminRow).toContainText("runs every model: the install is theirs");
	await expect(adminRow).toContainText("last seen");
	await expect(adminRow).toContainText("created");
	await expect(page.getByTestId("person-revoke-marcelo@waisman.dev")).toHaveCount(0);
	await expect(page.getByTestId("person-can-create-marcelo@waisman.dev")).toHaveCount(0);
	await expect(page.getByTestId("person-models-marcelo@waisman.dev")).toHaveCount(0);

	await page.getByTestId("person-revoke-guest@example.com").click();
	await expect(page.getByTestId("person-row-guest@example.com")).toContainText("revoked");
	await expect(page.getByTestId("person-can-create-guest@example.com")).toHaveCount(0);
	await expect(page.getByTestId("person-restore-guest@example.com")).toBeVisible();

	await page.getByTestId("person-models-sofia@example.com").click();
	await expect(page.getByTestId("person-models-dialog")).toBeVisible();
	const every = [
		"anthropic/sonnet-4.5",
		"anthropic/haiku-4.5",
		"anthropic/opus-4.5",
		"openai/gpt-5.2",
		"local/faux-1",
	];
	for (const value of every) {
		const box = page.getByTestId(`person-model-${value}`);
		if (!(await box.isChecked())) await box.check();
	}
	await page.getByTestId("person-models-save-sofia@example.com").click();
	await expect
		.poll(async () => (await callsWith(page, "set_person_models")).at(-1)?.args[0])
		.toEqual({ email: "sofia@example.com", models: [] });
});

test("secrets use the masked input, validate name/hosts/locations and override a global value", async ({
	page,
}) => {
	await openSettings(page);
	await page.getByRole("button", { name: /Secrets/ }).click();
	const cards = page.getByTestId("secrets-cards");
	await expect(cards).toBeVisible();
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("Locations");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText(
		"inherited from global",
	);
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("substitute");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("headers");
	await page.getByTestId("secret-add").click();
	await expect(page.getByTestId("secret-sub-headers")).toBeChecked();
	await page.getByTestId("secret-name").fill("sentry_dsn");
	await expect(page.getByTestId("secret-name")).toHaveValue("SENTRY_DSN");
	await page.getByTestId("secret-value").fill("value");
	await expect(page.getByTestId("secret-value")).toHaveAttribute("type", "text");
	const reveal = page.getByRole("button", { name: "Show secret" });
	await expect(reveal).toHaveAttribute("aria-pressed", "false");
	await reveal.click();
	await expect(page.getByRole("button", { name: "Hide secret" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await page.getByTestId("secret-description").fill("error reports");
	await expect(page.getByTestId("secret-save")).toBeDisabled();
	await page.getByTestId("secret-hosts").fill("sentry.io");
	await expect(page.getByTestId("secret-save")).toBeEnabled();
	await expect(page.getByTestId("secret-query-body-warning")).toHaveCount(0);
	await expect(page.getByTestId("secret-placeholder")).toHaveAttribute(
		"placeholder",
		"$ACORND_SENTRY_DSN",
	);
	await expect(page.getByTestId("secret-format")).toBeVisible();
	await page.getByTestId("secret-sub-headers").uncheck();
	await expect(page.getByTestId("secret-save")).toBeDisabled();
	await page.getByTestId("secret-sub-query").check();
	await expect(page.getByTestId("secret-save")).toBeEnabled();
	await expect(page.getByTestId("secret-query-body-warning")).toContainText(
		"Query and body values can appear in upstream logs, browser history, or caches.",
	);
	await page.getByTestId("secret-cancel").click();

	await page.getByTestId("secret-override-GITHUB_TOKEN").click();
	await expect(page.getByTestId("secret-dialog")).toContainText("Override GITHUB_TOKEN here");
	await expect(page.getByTestId("secret-name")).toBeDisabled();
	await expect(page.getByTestId("secret-placeholder")).toHaveValue("$MSB_GITHUB_TOKEN");
	await expect(page.getByTestId("secret-format")).toHaveValue("ghp_ prefix");
	await expect(page.getByTestId("secret-sub-headers")).toBeChecked();
	await page.getByTestId("secret-value").fill("override-value");
	await page.getByTestId("secret-placeholder").fill("123456789");
	await page.getByTestId("secret-format").fill("9-digit ID number");
	await page.getByTestId("secret-save").click();
	await expect
		.poll(async () => (await callsWith(page, "put_secret")).at(-1)?.args[0])
		.toEqual({
			workspace: "personal",
			scope: "workspace",
			body: {
				name: "GITHUB_TOKEN",
				description: "push to the repo and read issues",
				value: "override-value",
				hosts: ["api.github.com"],
				substitution: { headers: true, query: false, body: false },
				placeholder: "123456789",
				format: "9-digit ID number",
				allowEnv: true,
			},
		});
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText(
		"replaces the global value",
	);
	await expect(page.getByTestId("secret-global-row-GITHUB_TOKEN")).toContainText(
		"replaced in this workspace",
	);

	await page.getByTestId("secret-rotate-OPENAI_API_KEY").click();
	await expect(page.getByTestId("secret-rotate-form-OPENAI_API_KEY")).toContainText(
		"placeholder and format stay",
	);
	await page.getByTestId("secret-rotate-input").fill("rotated-openai");
	await page.getByTestId("secret-rotate-save-OPENAI_API_KEY").click();
	await expect
		.poll(async () => (await callsWith(page, "rotate_secret")).at(-1)?.args[0])
		.toEqual({
			workspace: "personal",
			scope: "global",
			name: "OPENAI_API_KEY",
			value: "rotated-openai",
		});
	await page.getByTestId("secret-override-OPENAI_API_KEY").click();
	await expect(page.getByTestId("secret-placeholder")).toHaveValue("$MSB_OPENAI_API_KEY");
	await expect(page.getByTestId("secret-format")).toHaveValue("sk- prefix");
	await page.getByTestId("secret-cancel").click();
});

test("an environment engine hides placeholder fields, shows env delivery and omits placeholder metadata on save", async ({
	page,
}) => {
	await openSettings(page, {
		slice8: {
			engines: [
				{
					name: "bwrap",
					default: true,
					isolated: true,
					installed: true,
					version: "0.11.0",
					substitutes: false,
					problem: "",
				},
			],
		},
	});
	await page.getByRole("button", { name: /Secrets/ }).click();
	const cards = page.getByTestId("secrets-cards");
	await expect(cards).toContainText("Locations");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("env");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).not.toContainText("substitute");
	await page.getByTestId("secret-override-GITHUB_TOKEN").click();
	await expect(page.getByTestId("secret-placeholder")).toHaveCount(0);
	await expect(page.getByTestId("secret-format")).toHaveCount(0);
	await expect(page.getByTestId("secret-form")).toContainText(
		"puts the value in the sandbox environment",
	);
	await page.getByTestId("secret-value").fill("override-value");
	await page.getByTestId("secret-save").click();
	await expect
		.poll(async () => (await callsWith(page, "put_secret")).at(-1)?.args[0])
		.toEqual({
			workspace: "personal",
			scope: "workspace",
			body: {
				name: "GITHUB_TOKEN",
				description: "push to the repo and read issues",
				value: "override-value",
				hosts: ["api.github.com"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: true,
			},
		});
});

test("a refused placeholder change keeps the editor fields and shows the server error", async ({
	page,
}) => {
	const refusal =
		"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";
	await openSettings(page, { slice8: { errors: { putSecret: refusal } } });
	await page.getByRole("button", { name: /Secrets/ }).click();
	await page.getByTestId("secret-override-GITHUB_TOKEN").click();
	await page.getByTestId("secret-value").fill("override-value");
	await page.getByTestId("secret-placeholder").fill("123456789");
	await page.getByTestId("secret-format").fill("9-digit ID number");
	await page.getByTestId("secret-save").click();
	await expect(page.getByTestId("secret-editor-error")).toHaveText(refusal);
	await expect(page.getByTestId("secret-form")).toBeVisible();
	await expect(page.getByTestId("secret-placeholder")).toHaveValue("123456789");
	await expect(page.getByTestId("secret-format")).toHaveValue("9-digit ID number");
	await expect(page.getByTestId("secret-value")).toHaveValue("override-value");
});

test("general settings show the checklist, persist the theme and follow the system, and sign out the gateway", async ({
	page,
}) => {
	const noModel = makeDefaults({
		installDefaults: {},
		workspaceDefaults: {},
		defaultModel: null,
		defaultThinking: "",
		defaultAgent: "",
	});
	await openSettings(page, {
		providerCatalog: {
			providers: [
				{
					id: "openai",
					name: "OpenAI",
					authenticated: false,
					authTypes: ["api_key"],
					models: [{ id: "gpt-5.2", name: "gpt-5.2" }],
				},
			],
		},
		providerAllowlist: {},
		providerState: makeState(noModel),
	});
	await expect(page.getByTestId("settings-setup")).toBeVisible();
	await expect(page.getByTestId("setup-step-provider")).toContainText("Add a provider key");
	await page.getByTestId("setup-open-provider").click();
	await expect(page.getByTestId("provider-search")).toBeVisible();
	await page.getByRole("button", { name: /Defaults/ }).click();
	await page.getByTestId("setup-open-remote").click();
	await expect(page.getByTestId("remote-status")).toBeVisible();
	await page.getByRole("button", { name: /Defaults/ }).click();

	await page.getByTestId("theme-light").click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	expect(await page.evaluate(() => window.localStorage.getItem("acornd.ui.theme"))).toBe(
		'"light"',
	);
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await expect(page.getByTestId("theme-light")).toHaveAttribute("aria-pressed", "true");
	await page.emulateMedia({ colorScheme: "dark" });
	await page.getByTestId("theme-system").click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await page.emulateMedia({ colorScheme: "light" });
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

	await expect(page.getByTestId("settings-session")).toContainText(
		"Signed in as marcelo@waisman.dev.",
	);
	await page.getByTestId("settings-sign-out").click();
	await expect(page.getByTestId("settings-session")).toContainText(
		"This browser is not signed in.",
	);
	await expect(page.getByTestId("settings-sign-out")).toBeDisabled();
	expect((await callsWith(page, "sign_out")).length).toBe(1);

	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: makeState(),
	});
	await openApp(page, "/?view=settings");
	await page.getByTestId("settings-pane-defaults").click();
	await expect(page.getByTestId("settings-theme")).toBeVisible();
	await expect(page.getByTestId("settings-session")).toBeVisible();
	await page.getByTestId("theme-dark").click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("general settings hide the checklist once every step is answered", async ({ page }) => {
	await openSettings(page, {
		slice8: {
			people: [
				{ email: "a@example.com", role: "member", state: "active" },
				{ email: "b@example.com", role: "member", state: "active" },
			],
		},
		remote: { status: { configured: true, restartRequired: false } },
	});
	await expect(page.getByTestId("settings-setup")).toHaveCount(0);
});

test("provider search, single-method auto-start, copy controls and Try again", async ({ page }) => {
	await openSettings(page, {
		providerCatalog: makeCatalog(false),
		providerAllowlist: {},
		providerAuthScripts: {
			"openai:api_key": [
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
			"anthropic:oauth": [
				{
					immediate: true,
					event: {
						kind: "device_code",
						userCode: "ABCD-1234",
						verificationUri: "https://device.example/verify",
					},
				},
			],
			"anthropic:api_key": [
				{
					immediate: true,
					event: { kind: "error", message: "gateway: API key was rejected" },
				},
			],
		},
	});
	await page.getByRole("button", { name: /Models & providers/ }).click();
	await page.getByTestId("provider-search").fill("open");
	await expect(page.getByTestId("provider-select-openai")).toBeVisible();
	await expect(page.getByTestId("provider-select-anthropic")).toHaveCount(0);
	await page.getByTestId("provider-search").fill("zzz");
	await expect(page.getByText("No provider matches.")).toBeVisible();
	await page.getByTestId("provider-search").fill("");

	await page.getByTestId("provider-select-openai").click();
	await expect(page.getByTestId("provider-connect")).toHaveText("Add key");
	await page.getByTestId("provider-connect").click();
	await expect(page.getByTestId("provider-login-dialog")).toBeVisible();
	await expect(page.getByTestId("provider-method-api_key")).toHaveCount(0);
	await expect(page.getByLabel("API key")).toBeVisible();
	await page.getByTestId("provider-cancel-flow").click();
	await expect(page.getByTestId("provider-login-dialog")).toHaveCount(0);

	await page.getByTestId("provider-select-anthropic").click();
	await page.getByTestId("provider-connect").click();
	await page.getByTestId("provider-method-api_key").click();
	await expect(page.getByTestId("provider-auth-error")).toContainText(
		"gateway: API key was rejected",
	);
	await page.getByTestId("provider-auth-retry").click();
	await expect(page.getByTestId("provider-method-api_key")).toBeVisible();
	await expect(page.getByTestId("provider-method-oauth")).toBeVisible();
	await page.getByTestId("provider-method-oauth").click();

	await installClipboard(page);
	await expect(page.getByTestId("provider-auth-user-code")).toHaveText("ABCD-1234");
	await page.getByTestId("provider-copy-code").click();
	await page.getByTestId("provider-copy-url").click();
	await expect
		.poll(async () => await copiedText(page))
		.toEqual(["ABCD-1234", "https://device.example/verify"]);
	await page.getByTestId("provider-cancel-flow").click();
});

const settingsAxisCases: Array<{
	name: string;
	capabilities: HostCapabilities;
	input: InputCapabilities;
	layout: LayoutMode;
}> = [
	{
		name: "wide+touch+mobile host",
		capabilities: defaultHostCapabilities("mobile"),
		input: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
	},
	{
		name: "wide+touch+web host",
		capabilities: defaultHostCapabilities("web"),
		input: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
	},
	{
		name: "compact+pointer+desktop host",
		capabilities: defaultHostCapabilities("desktop"),
		input: { touch: false, hover: true, pointer: "fine" },
		layout: "compact",
	},
	{
		name: "compact+pointer+web host",
		capabilities: defaultHostCapabilities("web"),
		input: { touch: false, hover: true, pointer: "fine" },
		layout: "compact",
	},
];

for (const scenario of settingsAxisCases) {
	test(`secrets settings support ${scenario.name}`, async ({ page }) => {
		await openSettings(page, {
			capabilities: scenario.capabilities,
			input: scenario.input,
			layout: scenario.layout,
		});
		if (scenario.layout === "compact") {
			await page.getByTestId("settings-pane-secrets").click();
		} else {
			await page.getByRole("button", { name: /Secrets/ }).click();
		}
		await expect(page.getByTestId("secrets-cards")).toBeVisible();
		await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("headers");
		await page.getByTestId("secret-add").click();
		await expect(page.getByTestId("secret-placeholder")).toBeVisible();
		await expect(page.getByTestId("secret-format")).toBeVisible();
		await page.getByTestId("secret-sub-query").check();
		await expect(page.getByTestId("secret-query-body-warning")).toBeVisible();
		await page.getByTestId("secret-cancel").click();
		await page.getByTestId("secret-add-global").click();
		await expect(page.getByTestId("secret-dialog")).toBeInViewport({ ratio: 1 });
		await expect(page.getByTestId("secret-save")).toBeInViewport();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("secret-dialog")).toHaveCount(0);
		await expect(page.getByTestId("secrets-cards")).toBeVisible();
		const state = await page.evaluate(async () => {
			const bridge = window.__ACORND_TEST_BRIDGE__;
			if (bridge === undefined) throw new Error("missing test bridge");
			return {
				capabilities: await bridge.capabilities(),
				layout: bridge.layoutMode(),
			};
		});
		expect(state).toEqual({
			capabilities: scenario.capabilities,
			layout: scenario.layout,
		});
	});
}
