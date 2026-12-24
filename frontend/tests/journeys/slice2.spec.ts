import { expect, test } from "@playwright/test";
import type { Gateway } from "../../src/bridge";
import { fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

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
		cost: 0.42,
	};
}

function workspaceState(title: string, conversationId: string, conversationTitle: string) {
	const workspace = {
		name: "personal",
		title,
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	const row = conversation(conversationId, conversationTitle);
	return {
		workspace,
		workspaces: [workspace],
		conversations: [row],
		conversation: row,
	};
}

const codingGateway: Gateway = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	state: "connected",
	email: "marcelo@waisman.dev",
};

const homeGateway: Gateway = {
	id: "home",
	name: "home",
	address: "http://home.example.ts.net:7777",
	state: "saved",
	email: "marcelo@waisman.dev",
};

const studioGateway: Gateway = {
	id: "studio",
	name: "studio",
	address: "http://studio.example.ts.net:7777",
	state: "offline",
};

const codingState = workspaceState("Coding room", "coding-chat", "Coding session");
const homeState = workspaceState("Home room", "home-chat", "Home session");
const labState = workspaceState("Lab room", "lab-chat", "Lab session");

test("switches between saved gateways and updates console data", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway],
		activeId: "coding",
		outcomes: { home: "connected" },
		gatewayWorkspaceStates: {
			coding: { personal: codingState },
			home: { personal: homeState },
		},
		gatewayEntries: {
			coding: { "personal/coding-chat": [textEntry(1, "Coding transcript")] },
			home: { "personal/home-chat": [textEntry(1, "Home transcript")] },
		},
		switchDelayMs: 220,
	});
	await openApp(page);
	await expect(page.getByTestId("gateway-switcher")).toContainText("coding");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
	await expect(page.getByTestId("workspace-switcher")).toContainText("Coding room");
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");

	await page.getByTestId("gateway-switcher").click();
	await expect(page.getByTestId("gateway-option-coding")).toContainText("✓");
	await page.getByTestId("gateway-option-home").click();
	await expect(page.getByText("Connecting to home…")).toBeVisible();
	await expect(page.getByTestId("gateway-switcher")).toContainText("home");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected", {
		timeout: 3000,
	});
	await expect(page.getByTestId("workspace-switcher")).toContainText("Home room");
	await expect(page.getByTestId("conversation-home-chat")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Home transcript");
	await expect(page.getByTestId("transcript")).not.toContainText("Coding transcript");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-coding").click();
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected", {
		timeout: 3000,
	});
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");

	const calls = await fakeGatewayCalls(page);
	const switches = calls
		.filter((call) => call.method === "switch_gateway")
		.map((call) => (call.args[0] as { id?: string }).id);
	expect(switches).toEqual(["home", "coding"]);
});

test("switches to offline and unauthorized gateways and back", async ({ page }) => {
	const locked: Gateway = {
		id: "locked",
		name: "locked",
		address: "https://locked.example.ts.net",
		state: "saved",
	};
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, studioGateway, locked],
		activeId: "coding",
		outcomes: { studio: "offline", locked: "unauthorized" },
		workspaceStates: { personal: codingState },
		entries: { "personal/coding-chat": [textEntry(1, "Coding transcript")] },
		switchDelayMs: 90,
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-studio").click();
	await expect(page.getByTestId("gateway-state")).toContainText(
		"No answer from http://studio.example.ts.net:7777",
	);
	await expect(page.getByTestId("gateway-switcher")).toContainText("offline");
	await expect(
		page.getByTestId("gateway-state").getByRole("button", { name: "Retry" }),
	).toBeVisible();

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-locked").click();
	await expect(page.getByTestId("gateway-state")).toContainText("Token rejected");
	await expect(page.getByTestId("gateway-switcher")).toContainText("unauthorized");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-coding").click();
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected", {
		timeout: 3000,
	});
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");
	const calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "switch_gateway").length).toBeGreaterThanOrEqual(
		3,
	);
});

for (const [active, outcome, stateText] of [
	["studio", "offline", "No answer from http://studio.example.ts.net:7777"],
	["locked", "unauthorized", "Token rejected"],
] as const) {
	test(`restores a saved ${outcome} active gateway with its list intact`, async ({ page }) => {
		const activeGateway: Gateway = {
			id: active,
			name: active,
			address: `http://${active}.example.ts.net:7777`,
			state: "saved",
		};
		await installFakeGateway(page, {
			kind: "tauri",
			gateways: [codingGateway, activeGateway],
			activeId: active,
			outcomes: { [active]: outcome, coding: "connected" },
			gatewayWorkspaceStates: { coding: { personal: codingState } },
			gatewayEntries: {
				coding: { "personal/coding-chat": [textEntry(1, "Coding transcript")] },
			},
			switchDelayMs: 80,
		});
		await openApp(page);
		await expect(page.getByTestId("gateway-state")).toContainText(stateText);
		await expect(page.getByTestId("gateway-switcher")).toContainText(active);
		await expect(page.getByTestId("gateway-switcher")).toContainText(outcome);
		await page.getByTestId("gateway-switcher").click();
		await expect(page.getByTestId("gateway-option-coding")).toBeVisible();
		await expect(page.getByTestId(`gateway-option-${active}`)).toBeVisible();
		await page.getByTestId("gateway-option-coding").click();
		await expect(page.getByTestId("gateway-switcher")).toContainText("connected", {
			timeout: 3000,
		});
		await expect(page.getByTestId("transcript")).toContainText("Coding transcript");
	});
}

test("adding a gateway preserves existing gateways and selects it", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway],
		activeId: "coding",
		outcomes: { home: "connected", lab: "connected" },
		gatewayWorkspaceStates: {
			coding: { personal: codingState },
			home: { personal: homeState },
			lab: { personal: labState },
		},
		gatewayEntries: {
			coding: { "personal/coding-chat": [textEntry(1, "Coding transcript")] },
			home: { "personal/home-chat": [textEntry(1, "Home transcript")] },
			lab: { "personal/lab-chat": [textEntry(1, "Lab transcript")] },
		},
		addDelayMs: 50,
		switchDelayMs: 60,
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");
	await page.getByTestId("gateway-switcher").click();
	const popupPromise = page.waitForEvent("popup");
	await page.getByTestId("gateway-connect-action").click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByTestId("gateway-form")).toBeVisible();
	await expect(popup.getByTestId("gateway-connect-email")).toBeVisible();
	await popup.getByTestId("gateway-connect-method-token").click();
	await popup.getByLabel("Gateway name").fill("lab");
	await popup.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("good-token");
	await popup.getByTestId("gateway-connect-submit").click();
	await expect(popup.getByTestId("gateway-row-lab")).toContainText("active");
	await expect(popup.getByTestId("gateway-row-coding")).toBeVisible();
	await expect(popup.getByTestId("gateway-row-home")).toBeVisible();
	await expect(page.getByTestId("gateway-switcher")).toContainText("lab");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected", {
		timeout: 3000,
	});
	await expect(page.getByTestId("workspace-switcher")).toContainText("Lab room");
	await expect(page.getByTestId("transcript")).toContainText("Lab transcript");
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "connect_gateway")).toBe(false);
	const popupCalls = await fakeGatewayCalls(popup);
	const connects = popupCalls.filter((call) => call.method === "connect_gateway");
	expect(connects).toHaveLength(1);
	expect(connects[0]?.args[0]).toMatchObject({
		address: "https://lab.example.ts.net",
		label: "lab",
	});
	await popup.close();
});

test("checking an inactive gateway does not change the active gateway", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway, studioGateway],
		activeId: "coding",
		outcomes: { home: "offline" },
		checkDelayMs: 40,
	});
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
	await page.getByTestId("gateway-row-home").click();
	await expect(page.getByTestId("gateway-switch")).toBeVisible();
	await page.getByTestId("gateway-check").click();
	await expect(page.getByTestId("gateway-row-home")).toContainText("offline");
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
	await expect(page.getByTestId("gateway-switch")).toBeVisible();
	await expect(page.locator(".dhead")).toContainText("offline");
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "check_gateway" && (call.args[0] as { id?: string }).id === "home",
		),
	).toBe(true);
});

test("replacing a token reports the error sentence, keeps failure state, then recovers", async ({
	page,
}) => {
	const badToken = "gateway: 401 that is not this install's token";
	const locked: Gateway = {
		id: "locked",
		name: "locked",
		address: "https://locked.example.ts.net",
		state: "saved",
	};
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [locked, codingGateway],
		activeId: "locked",
		outcomes: { locked: "unauthorized" },
		connectErrors: { badToken },
		addDelayMs: 30,
	});
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateway-row-locked")).toContainText("active");
	await expect(page.getByTestId("gateway-row-locked")).toContainText("unauthorized");
	await page.getByTestId("gateway-replace-token").click();
	await page.getByLabel("New gateway token").fill("wrong");
	await page.getByTestId("gateway-save-token").click();
	await expect(page.getByTestId("gateway-token-error")).toHaveText(badToken);
	await expect(page.getByTestId("gateway-row-locked")).toContainText("unauthorized");
	await expect(page.getByTestId("gateway-row-locked")).toContainText("active");

	await page.getByLabel("New gateway token").fill("good-token");
	await page.getByTestId("gateway-save-token").click();
	await expect(page.getByTestId("gateway-token-error")).toHaveCount(0);
	await expect(page.getByTestId("gateway-save-token")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-locked")).toContainText("active");
	await expect(page.getByTestId("gateway-row-locked")).not.toContainText("unauthorized");
	const calls = await fakeGatewayCalls(page);
	const replacements = calls.filter((call) => call.method === "replace_token");
	expect(replacements).toHaveLength(2);
	expect(replacements[1]?.args[0]).toMatchObject({ id: "locked", token: "good-token" });
});

test("forgetting the active gateway selects a remaining gateway", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway, studioGateway],
		activeId: "coding",
		outcomes: { home: "connected", studio: "offline" },
	});
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
	await page.getByTestId("gateway-forget").click();
	await expect(page.getByTestId("gateway-row-coding")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-home")).toContainText("active");
	await expect(page.getByTestId("gateway-row-studio")).toBeVisible();
	await expect(page.locator(".ttl")).toHaveText("home");
	await expect(page.getByTestId("gateway-switch")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "forget_gateway" &&
				(call.args[0] as { id?: string }).id === "coding",
		),
	).toBe(true);
});

test("commits name and address drafts on Enter and shows reconnect states", async ({ page }) => {
	const updateError = "gateway: cannot rewrite saved gateways right now";
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway],
		activeId: "coding",
		outcomes: { home: "connected" },
		updateErrors: { home: updateError },
		switchDelayMs: 100,
	});
	await openApp(page, "/?view=gateways");
	const nameInput = page.getByLabel("Gateway name input");
	const addressInput = page.getByLabel("Gateway address input");

	await nameInput.fill("work");
	await nameInput.press("Enter");
	await expect(page.getByTestId("gateway-row-coding")).toContainText("work");
	await expect(page.locator(".ttl")).toHaveText("work");
	let calls = await fakeGatewayCalls(page);
	let updates = calls.filter((call) => call.method === "update_gateway");
	expect(updates).toHaveLength(1);
	expect(updates[0]?.args[0]).toMatchObject({ id: "coding", name: "work" });

	await addressInput.fill("");
	await addressInput.press("Enter");
	await expect(page.getByTestId("gateway-field-error")).toHaveText("Address is required");
	await expect(addressInput).toHaveValue("https://coding.example.ts.net");
	calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "update_gateway")).toHaveLength(1);

	await addressInput.fill("http://unreachable.example.ts.net:7777");
	await addressInput.press("Enter");
	await expect(page.getByTestId("gateway-row-coding")).toContainText("offline");
	await expect(page.locator(".dhead")).toContainText("offline");
	calls = await fakeGatewayCalls(page);
	updates = calls.filter((call) => call.method === "update_gateway");
	expect(updates.at(-1)?.args[0]).toMatchObject({
		id: "coding",
		address: "http://unreachable.example.ts.net:7777",
	});

	await addressInput.fill("https://coding.example.ts.net");
	await addressInput.press("Enter");
	await expect(page.getByTestId("gateway-row-coding")).not.toContainText("offline", {
		timeout: 3000,
	});
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");

	await page.getByTestId("gateway-row-home").click();
	await page.getByLabel("Gateway name input").fill("bad");
	await page.getByLabel("Gateway name input").press("Enter");
	await expect(page.getByTestId("gateway-field-error")).toHaveText(updateError);
	await expect(page.getByLabel("Gateway name input")).toHaveValue("home");
	await expect(page.getByTestId("gateway-row-home")).toContainText("home");
});

test("secondary window titles follow the active gateway across windows", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [codingGateway, homeGateway],
		activeId: "coding",
		outcomes: { home: "connected" },
		gatewayWorkspaceStates: {
			coding: { personal: codingState },
			home: { personal: homeState },
		},
		gatewayEntries: {
			coding: { "personal/coding-chat": [textEntry(1, "Coding transcript")] },
			home: { "personal/home-chat": [textEntry(1, "Home transcript")] },
		},
		switchDelayMs: 60,
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Coding transcript");
	const settings = await page.context().newPage();
	await settings.goto("/?view=settings");
	await settings.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(settings.locator(".title")).toHaveText("Settings — coding");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-home").click();
	await expect(page.getByTestId("transcript")).toContainText("Home transcript", {
		timeout: 3000,
	});
	await expect(settings.locator(".title")).toHaveText("Settings — home", { timeout: 3000 });
	await settings.close();
});
