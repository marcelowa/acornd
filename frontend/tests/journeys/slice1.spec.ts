import { expect, test } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import { fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

function textEntry(id: number, text: string) {
	return {
		id,
		kind: "acornd.message",
		model: [{ content: text }],
	};
}

function conversation(id: string, title: string, updatedAt = Date.now()) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "1",
		updatedAt,
		tokens: 0,
		cost: 0.42,
	};
}

function workspaceState(
	workspace: Record<string, unknown>,
	workspaces: Record<string, unknown>[],
	conversations: Record<string, unknown>[],
) {
	const first = conversations[0];
	return {
		workspace,
		workspaces,
		conversations,
		...(first === undefined ? {} : { conversation: first }),
	};
}

const personal = {
	name: "personal",
	title: "Personal",
	kind: "personal",
	personal: true,
	running: true,
	status: "ready",
	members: [],
};

const savedGateway: GatewayInfo = {
	id: "saved",
	name: "saved",
	address: "https://saved.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

async function clickLoadEarlier(page: Parameters<typeof openApp>[0]): Promise<void> {
	// Playwright scrolls the top-of-transcript button into view, and that scroll reaches the
	// transcript's auto-load threshold, so the click races the load it just started. Dispatch
	// the click without scrolling to exercise the button itself.
	await page.getByTestId("load-earlier").evaluate((button) => {
		(button as HTMLButtonElement).click();
	});
}

test("connects from the Gateways window, updates the main console and restores on reload", async ({
	page,
}) => {
	const badToken = "gateway said: token not accepted (401)";
	const unreachable = "gateway said: dial tcp: no route to host";
	const conversationRow = conversation("welcome", "Welcome");
	const state = workspaceState(personal, [personal], [conversationRow]);
	await installFakeGateway(page, {
		kind: "tauri",
		workspaceStates: { personal: state },
		entries: {
			"personal/welcome": [textEntry(1, "Real gateway transcript")],
		},
		connectErrors: {
			badToken,
			unreachable,
		},
	});
	await openApp(page);
	await expect(page.getByTestId("gateway-state")).toContainText("No gateway");

	const popupPromise = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Connect gateway…" }).click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByRole("heading", { name: "Connect to an install" })).toBeVisible();
	await popup.getByTestId("onboarding-connect-method-token").click();

	await popup.getByLabel("Install address").fill("https://lab.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("wrong");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByTestId("onboarding-connect-error")).toHaveText(badToken);

	await popup.getByLabel("Install address").fill("https://unreachable.example.ts.net");
	await popup.getByLabel("Token or setup code").fill("good-token");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByTestId("onboarding-connect-error")).toHaveText(unreachable);

	const popupCalls = await fakeGatewayCalls(popup);
	expect(popupCalls.filter((call) => call.method === "probe_gateway")).toHaveLength(2);
	expect(popupCalls.filter((call) => call.method === "connect_gateway")).toHaveLength(1);

	await popup.getByLabel("Install address").fill("https://lab.example.ts.net");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect.poll(() => popup.isClosed()).toBe(true);

	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("conversation-welcome")).toContainText("Welcome");
	await expect(page.getByTestId("transcript")).toContainText("Real gateway transcript");

	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "restore_gateway")).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "load_workspace" &&
				(call.args[0] as { workspace?: string }).workspace === "personal",
		),
	).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "subscribe" && (call.args[0] as { lazy?: boolean }).lazy === true,
		),
	).toBe(true);

	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("gateway-state")).toHaveCount(0);
	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("transcript")).toContainText("Real gateway transcript");
	const restoredCalls = await fakeGatewayCalls(page);
	expect(restoredCalls.some((call) => call.method === "restore_gateway")).toBe(true);
});

test("opens a long session with the newest window and loads earlier pages on demand", async ({
	page,
}) => {
	const entries = Array.from({ length: 150 }, (_, index) =>
		textEntry(index + 1, `Entry ${index + 1}`),
	);
	const conversationRow = conversation("long", "Long session");
	const state = workspaceState(personal, [personal], [conversationRow]);
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceStates: { personal: state },
		entries: { "personal/long": entries },
		windowSize: 50,
	});
	await openApp(page);
	await expect(page.getByTestId("conversation-long")).toContainText("Long session");
	await expect(page.getByTestId("transcript")).toContainText("Entry 150");
	await expect(page.getByTestId("transcript")).not.toContainText("Entry 100");
	await expect(page.getByTestId("transcript").locator(".entry")).toHaveCount(50);

	const initialCalls = await fakeGatewayCalls(page);
	expect(initialCalls.some((call) => call.method === "load_entries")).toBe(false);
	expect(
		initialCalls.some(
			(call) =>
				call.method === "subscribe" &&
				(call.args[0] as { conversation?: string; lazy?: boolean }).conversation ===
					"long" &&
				(call.args[0] as { lazy?: boolean }).lazy === true,
		),
	).toBe(true);

	await clickLoadEarlier(page);
	await expect(page.getByTestId("transcript")).toContainText("Entry 100");
	await expect(page.getByTestId("transcript")).not.toContainText("Entry 50");
	expect(
		await page.getByTestId("transcript").evaluate((element) => element.scrollTop),
	).toBeGreaterThan(0);
	let calls = await fakeGatewayCalls(page);
	let pageCalls = calls.filter((call) => call.method === "load_entries");
	expect(pageCalls).toHaveLength(1);
	expect(pageCalls[0]?.args[0]).toMatchObject({
		workspace: "personal",
		conversation: "long",
		before: "101",
		limit: 50,
	});

	await page.getByTestId("transcript").evaluate((element) => {
		element.scrollTop = 0;
		element.dispatchEvent(new Event("scroll"));
	});
	await expect(page.getByTestId("transcript")).toContainText("Entry 1");
	await expect(page.getByTestId("transcript").locator(".entry")).toHaveCount(150);
	await expect(page.getByTestId("load-earlier")).toHaveCount(0);
	calls = await fakeGatewayCalls(page);
	pageCalls = calls.filter((call) => call.method === "load_entries");
	expect(pageCalls).toHaveLength(2);
	expect(pageCalls[1]?.args[0]).toMatchObject({
		workspace: "personal",
		conversation: "long",
		before: "51",
		limit: 50,
	});
});

test("merges a live frame without dropping loaded earlier entries", async ({ page }) => {
	const entries = Array.from({ length: 60 }, (_, index) =>
		textEntry(index + 1, `Entry ${index + 1}`),
	);
	const conversationRow = conversation("live", "Live session");
	const state = workspaceState(personal, [personal], [conversationRow]);
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceStates: { personal: state },
		entries: { "personal/live": entries },
		streamEvents: {
			"personal/live": [
				{
					delayMs: 120,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "live",
						seq: 2,
						pages: true,
						value: {
							entries: [textEntry(61, "Entry 61")],
							before: 10,
						},
					},
				},
			],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Entry 61");
	await expect(page.getByTestId("transcript")).toContainText("Entry 60");
	await clickLoadEarlier(page);
	await expect(page.getByTestId("transcript")).toContainText("Entry 1");
	await expect(page.getByTestId("transcript")).toContainText("Entry 61");
	const calls = await fakeGatewayCalls(page);
	const pageCalls = calls.filter((call) => call.method === "load_entries");
	expect(pageCalls).toHaveLength(1);
	expect(pageCalls[0]?.args[0]).toMatchObject({ before: "11", limit: 50 });
});

test("shows stream errors and reconnects on retry", async ({ page }) => {
	const conversationRow = conversation("stream", "Streaming session");
	const state = workspaceState(personal, [personal], [conversationRow]);
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceStates: { personal: state },
		entries: { "personal/stream": [textEntry(1, "Streamed entry")] },
		streamEvents: {
			"personal/stream": [
				{ delayMs: 40, kind: "error", data: "gateway stream failed: connection reset" },
				{ delayMs: 1, kind: "closed", data: null },
			],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Streamed entry");
	await expect(page.getByTestId("stream-state")).toContainText(
		"gateway stream failed: connection reset",
	);
	const before = await fakeGatewayCalls(page);
	expect(before.filter((call) => call.method === "subscribe")).toHaveLength(1);

	await page.getByTestId("stream-state").getByRole("button", { name: "Retry" }).click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "subscribe").length,
		)
		.toBe(2);
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "stop_stream")).toBe(true);
});

test("switches workspaces and replaces sessions and transcript", async ({ page }) => {
	const personalConversation = conversation("personal-chat", "Personal chat");
	const teamConversation = conversation("team-chat", "Team chat");
	const team = {
		name: "team",
		title: "Team room",
		kind: "room",
		personal: false,
		running: true,
		status: "ready",
		members: [],
	};
	const personalState = workspaceState(personal, [personal, team], [personalConversation]);
	const teamState = workspaceState(team, [personal, team], [teamConversation]);
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceStates: { personal: personalState, team: teamState },
		entries: {
			"personal/personal-chat": [textEntry(1, "Personal transcript")],
			"team/team-chat": [textEntry(1, "Team transcript")],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");

	await page.getByTestId("workspace-switcher").click();
	await expect(page.getByTestId("workspace-popover")).toBeVisible();
	await expect(page.getByTestId("workspace-option-team")).toContainText("team · room · ready");
	await page.getByTestId("workspace-option-team").click();
	await expect(page.getByTestId("workspace-popover")).toHaveCount(0);
	await expect(page.getByTestId("workspace-switcher")).toContainText("Team room");
	await expect(page.getByTestId("workspace-switcher")).toContainText("room · ready");
	await expect(page.getByTestId("workspace-switcher")).toHaveAttribute("title", "room · ready");
	await expect(page.getByTestId("conversation-team-chat")).toContainText("Team chat");
	await expect(page.getByTestId("conversation-personal-chat")).toHaveCount(0);
	await expect(page.getByTestId("transcript")).toContainText("Team transcript");
	await expect(page.getByTestId("transcript")).not.toContainText("Personal transcript");

	const calls = await fakeGatewayCalls(page);
	const loads = calls.filter((call) => call.method === "load_workspace");
	expect(loads.map((call) => (call.args[0] as { workspace?: string }).workspace)).toEqual([
		"personal",
		"team",
	]);
	expect(calls.some((call) => call.method === "stop_stream")).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "subscribe" &&
				(call.args[0] as { workspace?: string }).workspace === "team",
		),
	).toBe(true);
});
