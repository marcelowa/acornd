import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function conversation(id: string, title: string) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
}

function workspaceState(conversations: ReturnType<typeof conversation>[]) {
	const workspace = {
		name: "personal",
		title: "Personal",
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	const active = conversations[0];
	return {
		workspace,
		workspaces: [workspace],
		conversations,
		...(active === undefined ? {} : { conversation: active }),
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
		agent: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
			definition: "general",
		},
		defaultModel: { provider: "anthropic", modelId: "sonnet-4.5" },
		defaultThinking: "medium",
		defaultAgent: "general",
		agents: [{ name: "general", description: "default", source: "built-in", layer: "global" }],
		subagent: false,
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

function textEntry(id: number, text: string) {
	return { id, kind: "acornd.message", model: [{ content: text }] };
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

async function openWide(page: Page, options: Parameters<typeof installFakeGateway>[1], path = "/") {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "wide",
		...options,
	});
	await openApp(page, path);
}

async function openWebWide(page: Page, options: Parameters<typeof installFakeGateway>[1] = {}) {
	const first = conversation("c1", "Web session");
	await installFakeGateway(page, {
		kind: "web",
		host: "web",
		layout: "wide",
		gateways: defaultGateways,
		activeId: "coding",
		session: {
			signedIn: true,
			setup: false,
			owner: "marcelo@waisman.dev",
			email: "marcelo@waisman.dev",
		},
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Web transcript")] },
		...options,
	});
	await openApp(page, "/");
}

test("desktop inspector starts closed with an icon, toggles and resets on session switch and reload", async ({
	page,
}) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openWide(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("First transcript");
	await expect(page.getByTestId("inspector")).toHaveCount(0);

	const toggle = page.getByTestId("inspector-toggle");
	await expect(toggle).toHaveAttribute("aria-label", "Inspector");
	await expect(toggle).toHaveAttribute("title", "Inspector");
	await expect(toggle).toHaveText("");
	await expect(toggle.locator("svg")).toHaveCount(1);

	await toggle.click();
	await expect(page.getByTestId("inspector")).toBeVisible();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");

	await page.getByTestId("conversation-c2").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("Second session");
	await expect(page.getByTestId("inspector")).toHaveCount(0);

	await toggle.click();
	await expect(page.getByTestId("inspector")).toBeVisible();
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("transcript")).toBeVisible();
	await expect(page.getByTestId("inspector")).toHaveCount(0);
});

test("desktop header kebab sits beside Inspector with vertical dots and opens the current session menu", async ({
	page,
}) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openWide(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("First transcript");

	const inspector = page.getByTestId("inspector-toggle");
	const menuButton = page.getByTestId("desktop-session-menu");
	await expect(menuButton).toHaveAttribute("aria-label", "Session menu");
	await expect(menuButton).toHaveAttribute("title", "Session menu");
	await expect(menuButton).toHaveText("");
	await expect(menuButton.locator("svg")).toHaveCount(1);
	const inspectorBox = await inspector.boundingBox();
	const menuBox = await menuButton.boundingBox();
	expect(inspectorBox).not.toBeNull();
	expect(menuBox).not.toBeNull();
	expect(menuBox!.x).toBeGreaterThan(inspectorBox!.x);
	expect(
		Math.abs(inspectorBox!.y + inspectorBox!.height / 2 - (menuBox!.y + menuBox!.height / 2)),
	).toBeLessThan(2);

	const rowKebab = page.getByTestId("session-menu-c1");
	await expect(rowKebab).toHaveText("");
	await expect(rowKebab.locator("svg")).toHaveCount(1);

	await menuButton.click();
	const menu = page.getByTestId("session-menu");
	await expect(menu).toBeVisible();
	await expect(menu.locator(".smenu-head")).toHaveText("First session");
	await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "Compact…" })).toBeVisible();
	await expect(menu.getByRole("menuitem", { name: "Secrets" })).toBeVisible();
	await menu.getByRole("menuitem", { name: "Hide" }).click();
	await expect(menu).toHaveCount(0);
	await expect.poll(async () => (await callsWith(page, "hide_conversation")).length).toBe(1);
	expect((await callsWith(page, "hide_conversation"))[0]?.args[0]).toMatchObject({
		conversation: "c1",
		hidden: true,
	});
});

test("settings icon opens settings from desktop wide and compact console and sessions", async ({
	page,
}) => {
	await openWebWide(page);
	await expect(page.getByTestId("settings-open")).toHaveAttribute("aria-label", "Settings");
	await expect(page.getByTestId("settings-open").locator("svg")).toHaveCount(1);
	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();

	const first = conversation("c1", "Compact session");
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Compact transcript")] },
	});
	await openApp(page, "/");
	await expect(page.getByTestId("settings-open")).toHaveAttribute("aria-label", "Settings");
	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await expect(page.getByTestId("transcript")).toContainText("Compact transcript");

	await page.getByTestId("compact-sessions").click();
	const kebab = page.getByTestId("session-menu-c1");
	await expect(kebab).toHaveText("");
	await expect(kebab.locator("svg")).toHaveCount(1);
	await expect(page.getByTestId("settings-open")).toHaveAttribute("aria-label", "Settings");
	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await expect(page.locator(".compact-sessions-screen")).toBeVisible();
});

test("workspace switcher reaches the existing new workspace flow on desktop and compact", async ({
	page,
}) => {
	await openWebWide(page);
	await page.getByTestId("workspace-switcher").click();
	await expect(page.getByTestId("workspace-new-action")).toBeVisible();
	await expect(page.getByTestId("workspace-manage-action")).toBeVisible();
	await page.getByTestId("workspace-manage-action").click();
	await expect(page.getByTestId("workspaces")).toBeVisible();

	await page.goto("/");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("transcript")).toBeVisible();
	await page.getByTestId("workspace-switcher").click();
	await page.getByTestId("workspace-new-action").click();
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await page.getByLabel("New workspace name").fill("Docs Site");
	await page.getByTestId("create-workspace").click();
	await expect(page.locator(".ttl")).toHaveText("Docs Site");
	expect((await callsWith(page, "create_workspace")).at(-1)?.args[0]).toEqual({
		body: { name: "docs-site", title: "Docs Site", engine: "bwrap" },
	});

	const first = conversation("c1", "Compact session");
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Compact transcript")] },
	});
	await openApp(page, "/");
	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("compact-workspace-switcher").click();
	await expect(page.getByTestId("workspace-sheet")).toBeVisible();
	await expect(page.getByTestId("workspace-new-action")).toBeVisible();
	await expect(page.getByTestId("workspace-manage-action")).toBeVisible();
	await page.getByTestId("workspace-new-action").click();
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await page.getByLabel("New workspace name").fill("Compact room");
	await page.getByTestId("create-workspace").click();
	await expect(page.getByTestId("workspace-detail")).toBeVisible();
	await expect(page.getByTestId("workspace-title")).toHaveValue("Compact room");
	expect((await callsWith(page, "create_workspace")).at(-1)?.args[0]).toEqual({
		body: { name: "compact-room", title: "Compact room", engine: "bwrap" },
	});
});
