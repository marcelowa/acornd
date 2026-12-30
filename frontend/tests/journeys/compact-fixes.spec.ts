import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import {
	defaultGateways,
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

function conversation(id: string, title: string) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 120,
		cost: 0.42,
	};
}

function workspace(name = "personal", title = "Personal", kind = "personal") {
	return {
		name,
		title,
		kind,
		personal: kind === "personal",
		running: true,
		status: "ready",
		members: [{ email: "marcelo@waisman.dev", role: "owner" }],
	};
}

function workspaceState(
	conversations: ReturnType<typeof conversation>[],
	workspaceInfo = workspace(),
	workspaces = [workspace()],
	admin = true,
) {
	const active = conversations[0];
	return {
		workspace: workspaceInfo,
		workspaces,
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
					{
						id: "opus-4.5",
						name: "opus-4.5",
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
		agents: [
			{
				name: "general",
				description: "default",
				source: "built-in",
				layer: "global",
			},
		],
		subagent: false,
		admin,
		role: admin ? "owner" : "member",
		can: {
			makeRoom: admin,
			create: true,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: admin,
		},
	};
}

function textEntry(id: number, text: string) {
	return { id, kind: "acornd.message", model: [{ content: text }] };
}

function makeCatalog() {
	return {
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
					{
						id: "opus-4.5",
						name: "opus-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
		],
	};
}

function makeDefaults() {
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
	};
}

function makeProviderState() {
	return {
		workspace: workspace(),
		workspaces: [],
		conversations: [],
		providers: [],
		...makeDefaults(),
	};
}

async function openCompact(
	page: Page,
	options: FakeGatewayOptions = {},
	path = "/",
	viewport = { width: 390, height: 844 },
): Promise<void> {
	await page.setViewportSize(viewport);
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		...options,
	});
	await openApp(page, path);
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("compact composer keeps attach, summary and send on one line from 320px to 412px and uses one combined sheet", async ({
	page,
}) => {
	const first = conversation("c1", "Composer session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	const summary = page.getByTestId("composer-summary-chip");
	await expect(summary).toContainText("general · sonnet-4.5 · medium");
	for (const width of [320, 360, 412]) {
		await page.setViewportSize({ width, height: 800 });
		const attach = await page.getByTestId("attach").boundingBox();
		const chip = await summary.boundingBox();
		const send = await page.getByTestId("send").boundingBox();
		expect(attach, `attach ${width}`).not.toBeNull();
		expect(chip, `chip ${width}`).not.toBeNull();
		expect(send, `send ${width}`).not.toBeNull();
		expect(attach!.x + attach!.width).toBeLessThanOrEqual(chip!.x + 1);
		expect(chip!.x + chip!.width).toBeLessThanOrEqual(send!.x + 1);
		expect(
			Math.abs(attach!.y + attach!.height / 2 - (chip!.y + chip!.height / 2)),
		).toBeLessThan(2);
		expect(Math.abs(chip!.y + chip!.height / 2 - (send!.y + send!.height / 2))).toBeLessThan(2);
		expect(chip!.height).toBeLessThanOrEqual(40);
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth,
		);
		expect(overflow, `overflow at ${width}`).toBe(true);
	}
	await page.setViewportSize({ width: 360, height: 800 });
	await summary.click();
	const sheet = page.getByTestId("composer-sheet");
	await expect(sheet).toBeVisible();
	await expect(sheet).toContainText("Agent");
	await expect(sheet).toContainText("Model");
	await expect(sheet).toContainText("Effort");
	await sheet.getByTestId("model-option-opus-4.5").click();
	await expect(summary).toContainText("opus-4.5");
	await sheet.getByTestId("effort-high").click();
	await expect(summary).toContainText("high");
	await sheet.getByTestId("agent-default").click();
	await expect(summary).toContainText("general");
	await page.keyboard.press("Escape");
	await expect(sheet).toHaveCount(0);
});

test("keyboard inset pads the compact composer and scrolls a focused settings field above it", async ({
	page,
}) => {
	await page.addInitScript(() => {
		type FakeKeyboard = {
			overlaysContent: boolean;
			boundingRect: { top: number; height: number };
			addEventListener: (type: string, handler: () => void) => void;
			removeEventListener: (type: string, handler: () => void) => void;
		};
		const listeners = new Set<() => void>();
		const keyboard: FakeKeyboard = {
			overlaysContent: false,
			boundingRect: { top: window.innerHeight, height: 0 },
			addEventListener(type, handler) {
				if (type === "geometrychange") listeners.add(handler);
			},
			removeEventListener(type, handler) {
				if (type === "geometrychange") listeners.delete(handler);
			},
		};
		Object.defineProperty(navigator, "virtualKeyboard", {
			configurable: true,
			value: keyboard,
		});
		(
			window as unknown as { __setKeyboardInset?: (height: number) => void }
		).__setKeyboardInset = (height: number) => {
			keyboard.boundingRect = {
				top: window.innerHeight - height,
				height,
			};
			for (const handler of [...listeners]) handler();
		};
	});
	const first = conversation("c1", "Keyboard session");
	await openCompact(
		page,
		{
			workspaceStates: { personal: workspaceState([first]) },
			entries: { "personal/c1": [textEntry(1, "Existing")] },
			providerCatalog: makeCatalog(),
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
			providerState: makeProviderState(),
		},
		"/",
	);
	await page.getByTestId("composer-input").focus();
	await page.evaluate(() =>
		(
			window as unknown as { __setKeyboardInset?: (height: number) => void }
		).__setKeyboardInset?.(320),
	);
	await expect
		.poll(() =>
			page.evaluate(() =>
				getComputedStyle(document.documentElement)
					.getPropertyValue("--keyboard-inset")
					.trim(),
			),
		)
		.toBe("320px");
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					(
						navigator as unknown as {
							virtualKeyboard?: { overlaysContent?: boolean };
						}
					).virtualKeyboard?.overlaysContent === true,
			),
		)
		.toBe(true);
	const inputBox = await page.getByTestId("composer-input").boundingBox();
	expect(inputBox).not.toBeNull();
	expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(844 - 320);
	await page.evaluate(() =>
		(
			window as unknown as { __setKeyboardInset?: (height: number) => void }
		).__setKeyboardInset?.(0),
	);
	await expect
		.poll(() =>
			page.evaluate(() =>
				getComputedStyle(document.documentElement)
					.getPropertyValue("--keyboard-inset")
					.trim(),
			),
		)
		.toBe("0px");

	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("settings-open").click();
	await page.getByTestId("settings-pane-secrets").click();
	await page.getByTestId("secret-add").click();
	await page.getByTestId("secret-hosts").focus();
	await page.evaluate(() =>
		(
			window as unknown as { __setKeyboardInset?: (height: number) => void }
		).__setKeyboardInset?.(320),
	);
	await expect
		.poll(async () => {
			const box = await page.getByTestId("secret-hosts").boundingBox();
			return box !== null && box.y + box.height <= 844 - 320 + 1;
		})
		.toBe(true);
});

test("settings keeps the previous pane and scroll while loading, caches panes, and never blanks compact panes", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1200, height: 780 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "wide",
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5", "opus-4.5"] },
		providerState: makeProviderState(),
		slice8: { delayMs: { workspaceAgents: 400 } },
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("default-model-select")).toBeVisible();
	const pane = page.locator(".settings .pane-b");
	await pane.evaluate((element) => {
		element.scrollTop = 180;
	});
	const scrollBefore = await pane.evaluate((element) => element.scrollTop);
	const heightBefore = (await pane.boundingBox())?.height ?? 0;
	await page.getByRole("button", { name: /Agents/ }).click();
	await expect(page.getByTestId("settings-progress")).toBeVisible();
	await expect(page.getByText("Install defaults")).toBeVisible();
	await expect(page.getByTestId("agents-loading")).toHaveCount(0);
	expect((await pane.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
		Math.min(heightBefore, 280),
	);
	expect(await pane.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
	await expect(page.getByTestId("agent-row-general")).toBeVisible();
	await expect(page.getByTestId("settings-progress")).toHaveCount(0);
	await page.getByRole("button", { name: /Defaults/ }).click();
	await expect(page.getByTestId("default-model-select")).toBeVisible();
	expect(await pane.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
	const agentCalls = (await callsWith(page, "workspace_agents")).length;
	await page.getByRole("button", { name: /Agents/ }).click();
	await expect(page.getByTestId("agent-row-general")).toBeVisible();
	await expect(page.getByTestId("settings-progress")).toHaveCount(0);
	expect((await callsWith(page, "workspace_agents")).length).toBe(agentCalls);

	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: makeProviderState(),
		slice8: { delayMs: { listSecrets: 400 } },
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings-pane-secrets")).toBeVisible();
	await page.getByTestId("settings-pane-secrets").click();
	await expect(page.getByTestId("settings-progress")).toBeVisible();
	await expect(page.getByTestId("settings-pane-secrets")).toBeVisible();
	await expect(page.getByTestId("settings-secrets")).toBeVisible();
	await expect(page.getByTestId("secret-add")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-secrets").click();
	await expect(page.getByTestId("secret-add")).toBeVisible();
	await expect(page.getByTestId("settings-progress")).toHaveCount(0);
});

test("compact secrets are stacked cards with no horizontal overflow while wide keeps the table", async ({
	page,
}) => {
	await openCompact(
		page,
		{
			providerCatalog: makeCatalog(),
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
			providerState: makeProviderState(),
		},
		"/?view=settings&workspace=personal",
		{ width: 360, height: 800 },
	);
	await page.getByTestId("settings-pane-secrets").click();
	await expect(page.getByTestId("secrets-cards")).toBeVisible();
	await expect(page.getByTestId("secrets-table")).toHaveCount(0);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth <= window.innerWidth,
	);
	expect(overflow).toBe(true);
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("api.github.com");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("••••••••");
	await page.getByTestId("secret-rotate-NPM_TOKEN").click();
	await page.getByTestId("secret-rotate-input").fill("rotated-value");
	await page.getByTestId("secret-rotate-save-NPM_TOKEN").click();
	await expect.poll(async () => (await callsWith(page, "rotate_secret")).length).toBe(1);
	await page.getByTestId("secret-delete-GITHUB_TOKEN").click();
	await expect(page.getByTestId("secret-delete-confirm-GITHUB_TOKEN")).toBeVisible();
	await page.getByTestId("secret-delete-confirm-GITHUB_TOKEN").click();
	await expect.poll(async () => (await callsWith(page, "delete_secret")).length).toBe(1);
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toHaveCount(0);
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
	).toBe(true);

	await page.setViewportSize({ width: 1200, height: 780 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "wide",
		providerCatalog: makeCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: makeProviderState(),
	});
	await openApp(page, "/?view=settings&workspace=personal");
	await page.getByRole("button", { name: /Secrets/ }).click();
	await expect(page.getByTestId("secrets-table")).toBeVisible();
	await expect(page.getByTestId("secrets-cards")).toHaveCount(0);
});

test("compact contextual menus open next to their button, flip near the bottom and stay in view", async ({
	page,
}) => {
	const first = conversation("c1", "Menu session");
	const entries = Array.from({ length: 8 }, (_, index) =>
		textEntry(index + 1, `Entry ${index + 1} with some text`),
	);
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": entries },
	});
	await page.getByTestId("compact-session-menu").click();
	const headerButton = await page.getByTestId("compact-session-menu").boundingBox();
	const sessionMenu = await page.getByTestId("session-menu-sheet").boundingBox();
	expect(headerButton).not.toBeNull();
	expect(sessionMenu).not.toBeNull();
	expect(sessionMenu!.x + sessionMenu!.width).toBeLessThanOrEqual(390 - 4);
	expect(sessionMenu!.y).toBeGreaterThanOrEqual(headerButton!.y);
	expect(sessionMenu!.y).toBeLessThanOrEqual(headerButton!.y + headerButton!.height + 24);
	expect(sessionMenu!.y).toBeLessThan(844 - 150);
	await page.keyboard.press("Escape");

	const lastMenuButton = page.getByTestId("entry-menu-8");
	await expect(lastMenuButton).toBeVisible();
	const lastButton = await lastMenuButton.boundingBox();
	await lastMenuButton.click();
	const messageMenu = page.getByTestId("entry-menu-popover-8");
	await expect(messageMenu).toBeVisible();
	const messageBox = await messageMenu.boundingBox();
	expect(lastButton).not.toBeNull();
	expect(messageBox).not.toBeNull();
	expect(messageBox!.y).toBeGreaterThanOrEqual(4);
	expect(messageBox!.y + messageBox!.height).toBeLessThanOrEqual(844 - 4);
	const near =
		Math.abs(messageBox!.y - (lastButton!.y + lastButton!.height + 6)) <= 14 ||
		Math.abs(messageBox!.y + messageBox!.height - (lastButton!.y - 6)) <= 14;
	expect(near).toBe(true);
	await page.keyboard.press("Escape");

	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("session-menu-c1").click();
	const rowButton = await page.getByTestId("session-menu-c1").boundingBox();
	const rowMenu = await page.getByTestId("session-menu-sheet").boundingBox();
	expect(rowButton).not.toBeNull();
	expect(rowMenu).not.toBeNull();
	expect(rowMenu!.y).toBeGreaterThanOrEqual(rowButton!.y - 6);
	expect(rowMenu!.y).toBeLessThan(844 - 150);
});

test("compact header shares its width with the gateway chip, and gateways stay in settings", async ({
	page,
}) => {
	const first = conversation("c1", "Header session");
	await openCompact(
		page,
		{
			gateways: defaultGateways,
			workspaceStates: { personal: workspaceState([first]) },
			entries: { "personal/c1": [textEntry(1, "Existing")] },
		},
		"/",
	);
	await page.getByTestId("compact-sessions").click();
	const chip = page.getByTestId("compact-gateway-chip");
	await expect(chip).toContainText("coding");
	const workspace = page.getByTestId("compact-workspace-switcher");
	const settings = page.getByTestId("settings-open");
	const close = page.getByTestId("compact-sessions-close");
	expect(await page.getByTestId("compact-sessions-menu").count()).toBe(0);
	const workspaceBox = await workspace.boundingBox();
	const settingsBox = await settings.boundingBox();
	const closeBox = await close.boundingBox();
	expect(workspaceBox).not.toBeNull();
	expect(settingsBox).not.toBeNull();
	expect(closeBox).not.toBeNull();
	const chipBox = await chip.boundingBox();
	expect(chipBox).not.toBeNull();
	expect(chipBox!.height).toBeGreaterThanOrEqual(40);
	expect(workspaceBox!.width).toBeGreaterThan(chipBox!.width);
	expect(chipBox!.x).toBeGreaterThanOrEqual(workspaceBox!.x + workspaceBox!.width - 1);
	expect(settingsBox!.x).toBeGreaterThanOrEqual(chipBox!.x + chipBox!.width - 1);
	expect(closeBox!.x).toBeLessThan(workspaceBox!.x);

	await workspace.click();
	const sheet = page.getByTestId("workspace-sheet");
	await expect(sheet).toBeVisible();
	await expect(page.getByTestId("workspace-switch-gateway")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await chip.click();
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("gateway-row-coding")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();

	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("settings-gateways")).toBeVisible();
	await page.getByTestId("settings-gateways").click();
	await expect(page.getByTestId("gateways")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByRole("button", { name: "Back" }).click();
	await expect(page.getByTestId("compact-sessions")).toBeVisible();

	await page.getByTestId("conversation-c1").click();
	await expect(page.getByTestId("transcript")).toBeVisible();
	await page.getByTestId("compact-session-menu").click();
	await expect(page.getByTestId("session-menu-sheet")).toBeVisible();
	await expect(page.getByRole("menuitem", { name: "Gateways…" })).toHaveCount(0);
	await expect(page.getByTestId("session-menu-gateways")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("session-menu-sheet")).toHaveCount(0);
});

test("switching workspaces on compact and wide clears old sessions and shows loading or retry", async ({
	page,
}) => {
	const personalChat = conversation("personal-chat", "Personal chat");
	const teamChat = conversation("team-chat", "Team chat");
	const personal = workspace();
	const team = workspace("team", "Team room", "room");
	const personalState = workspaceState([personalChat], personal, [personal, team]);
	const teamState = workspaceState([teamChat], team, [personal, team]);
	await openCompact(
		page,
		{
			workspaceStates: { personal: personalState, team: teamState },
			entries: {
				"personal/personal-chat": [textEntry(1, "Personal transcript")],
				"team/team-chat": [textEntry(1, "Team transcript")],
			},
			gates: ["load_workspace:team"],
		},
		"/",
	);
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");
	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("compact-workspace-switcher").click();
	await page.getByTestId("workspace-option-team").click();
	await expect(page.getByTestId("workspace-sheet")).toHaveCount(0);
	await expect(page.getByTestId("sessions-loading")).toBeVisible();
	await expect(page.getByTestId("conversation-personal-chat")).toHaveCount(0);
	await expect(page.getByTestId("compact-workspace-switcher")).toContainText("Team room");
	await releaseFakeGate(page, "load_workspace:team");
	await expect(page.getByTestId("conversation-team-chat")).toBeVisible();
	await expect(page.getByTestId("sessions-loading")).toHaveCount(0);
	await expect(page.getByTestId("conversation-personal-chat")).toHaveCount(0);

	await page.setViewportSize({ width: 1200, height: 780 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "wide",
		workspaceStates: { personal: personalState, team: teamState },
		entries: {
			"personal/personal-chat": [textEntry(1, "Personal transcript")],
			"team/team-chat": [textEntry(1, "Team transcript")],
		},
		gates: ["load_workspace:team"],
	});
	await page.evaluate(() => window.localStorage.clear());
	await openApp(page, "/");
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");
	await page.getByTestId("workspace-switcher").click();
	await page.getByTestId("workspace-option-team").click();
	await expect(page.getByTestId("workspace-popover")).toHaveCount(0);
	await expect(page.getByTestId("rail-sessions-loading")).toBeVisible();
	await expect(page.getByTestId("conversation-personal-chat")).toHaveCount(0);
	await releaseFakeGate(page, "load_workspace:team");
	await expect(page.getByTestId("conversation-team-chat")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Team transcript");

	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: personalState, team: teamState },
		loadWorkspaceErrors: { team: "gateway is offline" },
	});
	await page.evaluate(() => window.localStorage.clear());
	await openApp(page, "/");
	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("compact-workspace-switcher").click();
	await page.getByTestId("workspace-option-team").click();
	await expect(page.getByTestId("sessions-error")).toContainText("gateway is offline");
	await expect(page.getByTestId("sessions-retry")).toBeVisible();
	const before = (await callsWith(page, "load_workspace")).length;
	await page.getByTestId("sessions-retry").click();
	await expect
		.poll(async () => (await callsWith(page, "load_workspace")).length)
		.toBeGreaterThan(before);
});

test("wide web settings closes back to the same conversation by button, Escape, browser back and a deep link", async ({
	page,
}) => {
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
			email: "marcelo@waisman.dev",
		},
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Web transcript")] },
	});
	await openApp(page, "/");
	await expect(page.getByTestId("transcript")).toContainText("Web transcript");
	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("settings-close")).toBeVisible();
	await page.getByTestId("settings-close").click();
	await expect(page.getByTestId("transcript")).toContainText("Web transcript");
	await expect(page.getByText("Web session", { exact: true }).first()).toBeVisible();

	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("transcript")).toContainText("Web transcript");

	await page.getByTestId("settings-open").click();
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.goBack();
	await expect(page.getByTestId("transcript")).toContainText("Web transcript");

	await page.goto("/settings");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("settings-close")).toBeVisible();
	await page.getByTestId("settings-close").click();
	await expect(page.getByTestId("transcript")).toContainText("Web transcript");
});

test("compact detail cards stay inside the screen", async ({ page }) => {
	await openCompact(page, { gateways: defaultGateways }, "/?view=gateways");
	const card = page.getByTestId("gateways").locator(".mcard").first();
	await expect(card).toBeVisible();
	const box = await card.boundingBox();
	// The card once carried the app root's class, and with it the root's height and width.
	expect(box!.x + box!.width).toBeLessThanOrEqual(390);
	expect(box!.height).toBeLessThan(600);
});
