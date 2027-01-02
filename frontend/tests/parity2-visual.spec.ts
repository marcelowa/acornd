import { test, expect, type Page } from "@playwright/test";
import type { GatewayInfo } from "../src/bridge";
import { installFakeGateway, openApp } from "./journeys/fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function state() {
	const workspace = {
		name: "personal",
		title: "Personal",
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	const first = {
		id: "c1",
		title: "Parity session",
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
	return {
		workspace,
		workspaces: [workspace],
		conversations: [first],
		conversation: first,
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: true,
				authType: "api_key",
				authTypes: ["api_key"],
				models: [
					{
						id: "sonnet-4.5",
						name: "sonnet-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
		],
		capabilities: { steer: true, subagents: true, sandbox: "bwrap" },
		agent: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
			definition: "general",
		},
		defaultModel: { provider: "anthropic", modelId: "sonnet-4.5" },
		defaultThinking: "medium",
		defaultAgent: "general",
		inherited: { model: true, thinking: true, agent: true },
		agents: [{ name: "general", description: "default", source: "built-in", layer: "global" }],
		subagent: false,
		admin: true,
		role: "owner",
		can: {
			makeRoom: true,
			create: true,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: true,
		},
	};
}

const providerCatalog = {
	providers: [
		{
			id: "anthropic",
			name: "Anthropic",
			authenticated: true,
			authType: "api_key",
			authTypes: ["api_key"],
			models: [
				{
					id: "sonnet-4.5",
					name: "sonnet-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
	],
};

async function ready(page: Page) {
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
}

for (const theme of ["dark", "light"] as const) {
	test(`compact general settings, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			layout: "compact",
			host: "mobile",
			workspaceStates: { personal: state() },
			providerCatalog,
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
		});
		await openApp(page, `/?view=settings&layout=compact&host=mobile&theme=${theme}`);
		await page.getByTestId("settings-pane-defaults").click();
		await expect(page.getByTestId("settings-theme")).toBeVisible();
		await expect(page.getByTestId("default-model-select")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`parity2-compact-settings-${theme}.png`);
	});

	test(`compact settings list, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			layout: "compact",
			host: "mobile",
			workspaceStates: { personal: state() },
			providerCatalog,
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
		});
		await openApp(page, `/?view=settings&layout=compact&host=mobile&theme=${theme}`);
		await expect(page.getByTestId("settings-pane-secrets")).toBeVisible();
		await expect(page.getByTestId("settings-gateways")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`compact-settings-list-${theme}.png`);
	});

	test(`compact secrets cards, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			layout: "compact",
			host: "mobile",
			workspaceStates: { personal: state() },
			providerCatalog,
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
		});
		await openApp(page, `/?view=settings&layout=compact&host=mobile&theme=${theme}`);
		await page.getByTestId("settings-pane-secrets").click();
		await expect(page.getByTestId("secrets-cards")).toBeVisible();
		await expect(page.getByTestId("secret-row-NPM_TOKEN")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`compact-secrets-${theme}.png`);
		await page.getByTestId("secret-row-NPM_TOKEN").click();
		await expect(page.getByTestId("secret-detail")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`compact-secrets-detail-${theme}.png`);
	});

	test(`wide secrets cards, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 1200, height: 780 });
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			layout: "wide",
			host: "desktop",
			workspaceStates: { personal: state() },
			providerCatalog,
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
		});
		await openApp(page, `/?view=settings&layout=wide&host=desktop&theme=${theme}`);
		await page.getByRole("button", { name: /Secrets/ }).click();
		await expect(page.getByTestId("secrets-cards")).toBeVisible();
		await expect(page.getByTestId("secret-row-NPM_TOKEN")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`wide-secrets-${theme}.png`);
		await page.getByTestId("secret-row-NPM_TOKEN").click();
		await expect(page.getByTestId("secret-detail")).toBeVisible();
		await ready(page);
		await expect(page).toHaveScreenshot(`wide-secrets-detail-${theme}.png`);
	});

	test(`compact release page, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			layout: "compact",
			host: "mobile",
			slice8: {},
		});
		await openApp(page, `/?view=update&layout=compact&host=mobile&theme=${theme}`);
		await expect(page.getByTestId("release-card")).toBeVisible();
		await expect(page.getByTestId("release-notes").locator("ul li")).toHaveCount(3);
		await ready(page);
		await expect(page).toHaveScreenshot(`parity2-compact-release-${theme}.png`);
	});
}
