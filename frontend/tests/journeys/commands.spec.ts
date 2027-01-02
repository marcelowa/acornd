import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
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

const providers = [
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
];

function textEntry(id: number, text: string) {
	return { id, kind: "acornd.message", model: [{ content: text }] };
}

function toolEntry(id: number, output: string) {
	return {
		id,
		kind: "pi.tool-result",
		model: [{ content: output, toolName: "go test", toolCallId: "call-1" }],
	};
}

function conversation(id: string, title: string, running = false) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
}

function workspaceState(
	conversations: ReturnType<typeof conversation>[],
	options: { draft?: unknown } = {},
) {
	const workspace = {
		name: "personal",
		title: "Personal",
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	return {
		workspace,
		workspaces: [workspace],
		conversations,
		...(conversations[0] === undefined ? {} : { conversation: conversations[0] }),
		providers,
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
		...(options.draft === undefined ? {} : { draft: options.draft }),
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

async function openRealConsole(page: Page, options: FakeGatewayOptions) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		...options,
	});
	await openApp(page);
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("new session reaches the same command from button, palette and shortcut", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
	});
	await expect(page.locator(".conv-head .ct")).toHaveText("First session");

	await page.getByTestId("new-session").click();
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(1);

	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette")).toBeVisible();
	await page.getByTestId("palette-input").fill("new session");
	await page.getByTestId("palette-item-action-new").click();
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(2);

	await page.keyboard.press("Control+N");
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(3);
});

test("stop run reaches the same command from composer, session menu and shortcut", async ({
	page,
}) => {
	const first = conversation("c1", "First session", true);
	const second = conversation("c2", "Second session", true);
	const third = conversation("c3", "Third session", true);
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second, third]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
			"personal/c3": [textEntry(3, "Third transcript")],
		},
	});
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await page.getByTestId("composer-stop").click();
	await expect.poll(async () => (await callsWith(page, "abort_conversation")).length).toBe(1);

	const row = page.getByTestId("conversation-c2");
	await row.hover();
	await page.getByTestId("session-menu-c2").click();
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Stop run" }).click();
	await expect.poll(async () => (await callsWith(page, "abort_conversation")).length).toBe(2);

	await page.getByTestId("conversation-c3").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("Third session");
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await page.keyboard.press("Control+.");
	await expect.poll(async () => (await callsWith(page, "abort_conversation")).length).toBe(3);

	const aborts = await callsWith(page, "abort_conversation");
	expect(aborts.map((call) => (call.args[0] as { conversation?: string }).conversation)).toEqual([
		"c1",
		"c2",
		"c3",
	]);
});

test("palette compact and hide run the same session commands as the row menu", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});

	await page.keyboard.press("Control+K");
	await page.getByTestId("palette-input").fill("compact session");
	await page.getByTestId("palette-item-action-compact").click();
	await expect(page.getByTestId("compact-dialog")).toBeVisible();
	expect(await callsWith(page, "compact_preview")).toHaveLength(1);
	expect((await callsWith(page, "compact_preview"))[0]?.args[0]).toMatchObject({
		conversation: "c1",
	});
	await page.getByTestId("compact-cancel").click();
	await expect(page.getByTestId("compact-dialog")).toHaveCount(0);

	await page.keyboard.press("Control+K");
	await page.getByTestId("palette-input").fill("archive session");
	await page.getByTestId("palette-item-action-hide").click();
	await expect.poll(async () => (await callsWith(page, "hide_conversation")).length).toBe(1);
	expect((await callsWith(page, "hide_conversation"))[0]?.args[0]).toMatchObject({
		conversation: "c1",
		hidden: true,
	});
});

test("palette navigation reaches the shared route host once per action", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	await page.keyboard.press("Control+K");
	await page.getByTestId("palette-input").fill("workspaces");
	await page.getByTestId("palette-item-action-workspaces").click();
	await expect(page.getByTestId("workspaces")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "openWindow")).toEqual([
		{ method: "openWindow", args: ["workspaces"] },
	]);
});

test("touch hosts show compact visible actions and bind no shortcuts", async ({ page }) => {
	const first = conversation("c1", "Touch session");
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		capabilities: defaultHostCapabilities("mobile"),
		layout: "compact",
		workspaceStates: {
			personal: workspaceState([first], {
				draft: {
					text: "",
					attachments: [{ id: "a1", name: "notes.md", size: 3, mime: "text/markdown" }],
					updatedAt: Date.now(),
				},
			}),
		},
		entries: {
			"personal/c1": [textEntry(1, "Copy me"), toolEntry(2, "tool output")],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Copy me");

	await expect(page.locator(".search .kbd")).toHaveCount(0);
	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette")).toHaveCount(0);
	await page.keyboard.press("Control+N");
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(0);

	await page.getByTestId("inspector-toggle").click();
	await expect(page.getByTestId("inspector")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("inspector")).toHaveCount(0);

	const entry = page.getByTestId("entry-1");
	await expect
		.poll(
			async () =>
				await entry
					.locator(".entry-actions")
					.evaluate((element) => getComputedStyle(element).opacity),
		)
		.toBe("1");
	const entryMenuButton = page.getByTestId("entry-menu-1");
	await expect(entryMenuButton).toBeVisible();
	await entryMenuButton.click();
	const entryMenu = page.getByTestId("entry-menu-popover-1");
	await expect(entryMenu).toBeVisible();
	await expect(entryMenu.getByRole("menuitem", { name: "Copy" })).toBeVisible();
	await expect(entryMenu.getByRole("menuitem", { name: "Fork" })).toBeVisible();

	const toolCopy = page
		.getByTestId("tool-go test")
		.getByRole("button", { name: "Copy tool output" });
	await expect(toolCopy).toBeVisible();
	await expect
		.poll(async () => await toolCopy.evaluate((element) => getComputedStyle(element).opacity))
		.toBe("1");
	const removeAttachment = page.getByRole("button", { name: "Remove notes.md" });
	await expect(removeAttachment).toBeVisible();
	await expect
		.poll(
			async () =>
				await removeAttachment.evaluate((element) => getComputedStyle(element).opacity),
		)
		.toBe("1");

	await entryMenu.getByRole("menuitem", { name: "Fork" }).click();
	await expect.poll(async () => (await callsWith(page, "fork_conversation")).length).toBe(1);

	await page.getByTestId("compact-sessions").click();
	const kebab = page.getByTestId("session-menu-c1");
	await expect(kebab).toBeVisible();
	await kebab.click();
	await expect(page.getByTestId("session-menu-sheet")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("session-menu-sheet")).toHaveCount(0);
});

test("desktop rest keeps hover actions hidden until the row is hovered", async ({ page }) => {
	const first = conversation("c1", "Desktop session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Desktop transcript")] },
	});
	await expect(page.getByTestId("transcript")).toContainText("Desktop transcript");
	expect(
		await page
			.getByTestId("entry-1")
			.locator(".entry-actions")
			.evaluate((element) => getComputedStyle(element).opacity),
	).toBe("0");
	expect(
		await page
			.getByTestId("session-menu-c1")
			.evaluate((element) => getComputedStyle(element).opacity),
	).toBe("0");
});

test("disabling shortcuts hides hints and leaves shortcut keys unbound", async ({ page }) => {
	const first = conversation("c1", "First session");
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		capabilities: { ...defaultHostCapabilities("desktop"), shortcuts: false },
		layout: "wide",
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
	});
	await openApp(page, "/?palette=1");
	await expect(page.getByTestId("transcript")).toContainText("First transcript");
	await expect(page.getByTestId("palette")).toBeVisible();
	await expect(page.locator(".search .kbd")).toHaveCount(0);
	await expect(page.locator(".palette .pf")).toHaveCount(0);
	await expect(page.locator(".palette .pi > .mono")).toHaveCount(0);
	await expect(page.getByTestId("palette-item-action-new").locator(".kind")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette")).toHaveCount(0);
	await page.keyboard.press("Control+I");
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.keyboard.press("Control+N");
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(0);
});
