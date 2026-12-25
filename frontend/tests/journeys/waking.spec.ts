import { expect, test } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import { fakeGatewayCalls, installFakeGateway, openApp, releaseFakeGate } from "./fake-gateway";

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

const savedGateway: GatewayInfo = {
	id: "saved",
	name: "saved",
	address: "https://saved.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

const personalStopped = {
	name: "personal",
	title: "Personal",
	kind: "personal",
	personal: true,
	running: false,
	status: "stopped",
	members: [],
};

const teamStopped = {
	name: "team",
	title: "Team room",
	kind: "room",
	personal: false,
	running: false,
	status: "stopped",
	members: [],
};

test("wakes a stopped personal workspace on startup with list and stage updates", async ({
	page,
}) => {
	const personalReady = { ...personalStopped, running: true, status: "ready" };
	const welcome = conversation("welcome", "Welcome");
	const personalState = {
		workspace: personalReady,
		workspaces: [personalReady, teamStopped],
		conversations: [welcome],
		conversation: welcome,
	};
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceList: {
			workspacesDir: "",
			workspaces: [personalStopped, teamStopped],
		},
		workspaceStates: { personal: personalState },
		workspaceStatuses: {
			personal: [
				{ status: "opening", stage: "pulling image" },
				{ status: "opening", stage: "pulling image" },
				{ status: "opening", stage: "loading workspace" },
			],
		},
		gates: ["load_workspace:personal"],
		entries: { "personal/welcome": [textEntry(1, "Wake transcript")] },
	});
	await openApp(page);
	const wake = page.getByTestId("workspace-waking");
	await expect(wake).toBeVisible();
	await expect(wake.locator(".waking-heading")).toHaveText("Opening Personal");
	await expect(wake.locator(".waking-stage")).toHaveText("pulling image");

	await page.getByTestId("workspace-switcher").click();
	await expect(page.getByTestId("workspace-popover")).toBeVisible();
	await expect(page.getByTestId("workspace-option-team")).toContainText("stopped");
	await expect(page.getByTestId("workspace-option-personal")).toContainText(
		"opening · pulling image",
	);
	await expect(page.getByTestId("gateway-switcher")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("workspace-popover")).toHaveCount(0);

	await expect(wake.locator(".waking-stage")).toHaveText("loading workspace", {
		timeout: 10_000,
	});
	await expect(page.locator(".conv-head .cm")).toContainText("opening · loading workspace");
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "list_workspaces")).toBe(true);

	await releaseFakeGate(page, "load_workspace:personal");
	await expect(page.getByTestId("conversation-welcome")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Wake transcript");
	await expect(page.getByTestId("workspace-waking")).toHaveCount(0);
});

test("shows stages while switching workspaces and keeps the switcher usable", async ({ page }) => {
	const personalReady = { ...personalStopped, running: true, status: "ready" };
	const teamReady = { ...teamStopped, running: true, status: "ready" };
	const personalChat = conversation("personal-chat", "Personal chat");
	const teamChat = conversation("team-chat", "Team chat");
	const personalState = {
		workspace: personalReady,
		workspaces: [personalReady, teamStopped],
		conversations: [personalChat],
		conversation: personalChat,
	};
	const teamState = {
		workspace: teamReady,
		workspaces: [personalReady, teamReady],
		conversations: [teamChat],
		conversation: teamChat,
	};
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceList: {
			workspacesDir: "",
			workspaces: [personalStopped, teamStopped],
		},
		workspaceStates: { personal: personalState, team: teamState },
		workspaceStatuses: {
			team: [
				{ status: "opening", stage: "pulling image" },
				{ status: "opening", stage: "starting sandbox" },
			],
		},
		gates: ["load_workspace:team"],
		entries: {
			"personal/personal-chat": [textEntry(1, "Personal transcript")],
			"team/team-chat": [textEntry(1, "Team transcript")],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");

	await page.getByTestId("workspace-switcher").click();
	await page.getByTestId("workspace-option-team").click();
	const wake = page.getByTestId("workspace-waking");
	await expect(wake.locator(".waking-heading")).toHaveText("Opening Team room");
	await expect(wake.locator(".waking-stage")).toHaveText("pulling image");
	await expect(wake.locator(".waking-stage")).toHaveText("starting sandbox", {
		timeout: 10_000,
	});
	await expect(page.getByTestId("transcript")).toHaveCount(0);

	await page.getByTestId("workspace-switcher").click();
	await expect(page.getByTestId("workspace-option-team")).toContainText(
		"opening · starting sandbox",
	);
	await expect(page.getByTestId("workspace-option-personal")).toContainText("ready");
	await page.keyboard.press("Escape");

	await releaseFakeGate(page, "load_workspace:team");
	await expect(page.getByTestId("conversation-team-chat")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Team transcript");
	await expect(page.getByTestId("workspace-waking")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "load_workspace" &&
				(call.args[0] as { workspace?: string }).workspace === "team",
		),
	).toBe(true);
});

test("switching away while waking ignores stale completion and stops polling", async ({ page }) => {
	const personalReady = { ...personalStopped, running: true, status: "ready" };
	const teamReady = { ...teamStopped, running: true, status: "ready" };
	const personalChat = conversation("personal-chat", "Personal chat");
	const teamChat = conversation("team-chat", "Team chat");
	const personalState = {
		workspace: personalReady,
		workspaces: [personalReady, teamReady],
		conversations: [personalChat],
		conversation: personalChat,
	};
	const teamState = {
		workspace: teamReady,
		workspaces: [personalReady, teamReady],
		conversations: [teamChat],
		conversation: teamChat,
	};
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		workspaceList: {
			workspacesDir: "",
			workspaces: [personalReady, teamStopped],
		},
		workspaceStates: { personal: personalState, team: teamState },
		workspaceStatuses: {
			team: [{ status: "opening", stage: "pulling image" }],
		},
		gates: ["load_workspace:team"],
		entries: {
			"personal/personal-chat": [textEntry(1, "Personal transcript")],
			"team/team-chat": [textEntry(1, "Team transcript")],
		},
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");

	await page.getByTestId("workspace-switcher").click();
	await page.getByTestId("workspace-option-team").click();
	await expect(page.getByTestId("workspace-waking")).toBeVisible();
	await expect(page.getByTestId("workspace-waking").locator(".waking-stage")).toHaveText(
		"pulling image",
	);

	await page.getByTestId("workspace-switcher").click();
	await page.getByTestId("workspace-option-personal").click();
	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");
	await expect(page.getByTestId("transcript")).not.toContainText("Team transcript");
	await releaseFakeGate(page, "load_workspace:team");
	const teamStatusBefore = (await fakeGatewayCalls(page)).filter(
		(call) =>
			call.method === "workspace_status" &&
			(call.args[0] as { workspace?: string }).workspace === "team",
	).length;

	await page.waitForTimeout(850);
	await expect(page.getByTestId("workspace-switcher")).toContainText("Personal");
	await expect(page.getByTestId("transcript")).toContainText("Personal transcript");
	await expect(page.getByTestId("transcript")).not.toContainText("Team transcript");
	await expect(page.getByTestId("conversation-team-chat")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	const teamStatusAfter = calls.filter(
		(call) =>
			call.method === "workspace_status" &&
			(call.args[0] as { workspace?: string }).workspace === "team",
	).length;
	expect(teamStatusAfter).toBe(teamStatusBefore);
	expect(
		calls.filter(
			(call) =>
				call.method === "load_workspace" &&
				(call.args[0] as { workspace?: string }).workspace === "team",
		),
	).toHaveLength(1);
});
