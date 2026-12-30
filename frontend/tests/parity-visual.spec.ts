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
		engines: [
			{
				name: "bwrap",
				default: true,
				isolated: true,
				installed: true,
				substitutes: true,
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
		sandbox: { engine: "bwrap", status: "ready", tools: true },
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

async function openCompact(
	page: Page,
	theme: "dark" | "light",
	options: Parameters<typeof installFakeGateway>[1],
) {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: state() },
		entries: {
			"personal/c1": [
				{
					id: 1,
					kind: "acornd.message",
					model: [{ content: "Existing transcript" }],
				},
			],
		},
		...options,
	});
	await openApp(page, `/?layout=compact&host=mobile&theme=${theme}`);
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
}

for (const theme of ["dark", "light"] as const) {
	test(`compact secret request card, ${theme}`, async ({ page }) => {
		await openCompact(page, theme, {
			streamEvents: {
				"personal/c1": [
					{
						delayMs: 10,
						kind: "secret",
						data: {
							kind: "request",
							requestId: "s1",
							conversationId: "c1",
							name: "PORTAL_ID",
							description: "sign in to the portal",
							hosts: ["portal.example.org"],
							substitution: { headers: false, query: false, body: true },
							placeholder: "123456789",
							format: "9-digit ID number",
						},
					},
				],
			},
		});
		await expect(page.getByTestId("secret-request-dialog")).toBeVisible();
		await expect(page).toHaveScreenshot(`parity-compact-secret-${theme}.png`);
	});

	test(`compact slash command menu, ${theme}`, async ({ page }) => {
		await openCompact(page, theme, {
			commands: [
				{ name: "compact", description: "Compact the context now", source: "builtin" },
				{
					name: "context",
					description: "Show what the model saw",
					source: "workspace",
					argumentHint: "[turn]",
				},
				{ name: "review", description: "Review the diff", source: "workspace" },
			],
		});
		const input = page.getByTestId("composer-input");
		await input.fill("/co");
		await expect(page.getByTestId("slash-menu")).toBeVisible();
		await input.blur();
		await expect(page).toHaveScreenshot(`parity-compact-slash-${theme}.png`);
	});
}
