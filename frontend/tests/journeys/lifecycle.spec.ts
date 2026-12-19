import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo, LifecycleEvent } from "../../src/bridge";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function conversation(id: string, title: string, options: { running?: boolean } = {}) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: options.running ?? false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 120,
		cost: 0.42,
	};
}

function workspace(name: string, personal: boolean) {
	return {
		name,
		title: personal ? "Personal" : name,
		kind: personal ? "personal" : "room",
		personal,
		running: true,
		status: "ready",
		members: [{ email: "marcelo@waisman.dev", role: "owner" }],
	};
}

function workspaceState(
	name: string,
	conversations: ReturnType<typeof conversation>[],
	options: { personal?: boolean; runsFailed?: number } = {},
) {
	const current = workspace(name, options.personal ?? name === "personal");
	const active = conversations[0];
	return {
		workspace: current,
		workspaces: [workspace("personal", true), workspace("site", false)],
		conversations: conversations.map((item, index) =>
			index === 0 && options.runsFailed !== undefined
				? { ...item, runsFailed: options.runsFailed }
				: item,
		),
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

function textEntry(id: number, text: string) {
	return { id, kind: "acornd.message", model: [{ content: text }] };
}

async function emitLifecycle(page: Page, event: LifecycleEvent): Promise<void> {
	await page.evaluate((next) => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { emitLifecycle: (value: LifecycleEvent) => void };
			}
		).__ACORND_TEST_GATEWAY__;
		control?.emitLifecycle(next);
	}, event);
}

async function emitBack(page: Page): Promise<void> {
	await page.evaluate(() => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { emitBack: () => void };
			}
		).__ACORND_TEST_GATEWAY__;
		control?.emitBack();
	});
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

async function openCompact(
	page: Page,
	options: Parameters<typeof installFakeGateway>[1] = {},
	path = "/",
) {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		...options,
	});
	await openApp(page, path);
}

test("background flushes the draft and stops the stream; resume, foreground and network reconnect", async ({
	page,
}) => {
	const active = conversation("c1", "Running session", { running: true });
	await openCompact(page, {
		workspaceStates: { personal: workspaceState("personal", [active]) },
		entries: { "personal/c1": [textEntry(1, "Existing transcript")] },
	});
	await expect(page.getByTestId("transcript")).toContainText("Existing transcript");
	await expect.poll(async () => (await callsWith(page, "subscribe")).length).toBe(1);

	const input = page.getByTestId("composer-input");
	await input.fill("Draft before background");
	await emitLifecycle(page, { kind: "background" });
	await expect
		.poll(async () =>
			(await callsWith(page, "save_draft_keepalive")).map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			text: "Draft before background",
			attachments: [],
		});
	await expect.poll(async () => (await callsWith(page, "stop_stream")).length).toBe(1);

	const loadsBeforeResume = (await callsWith(page, "load_workspace")).length;
	await emitLifecycle(page, { kind: "resume" });
	await expect.poll(async () => (await callsWith(page, "subscribe")).length).toBe(2);
	await expect
		.poll(async () => (await callsWith(page, "load_workspace")).length)
		.toBeGreaterThan(loadsBeforeResume);

	await emitLifecycle(page, { kind: "network", online: false });
	await expect.poll(async () => (await callsWith(page, "stop_stream")).length).toBe(2);
	await emitLifecycle(page, { kind: "network", online: true });
	await expect.poll(async () => (await callsWith(page, "subscribe")).length).toBe(3);

	await emitLifecycle(page, { kind: "background" });
	await expect.poll(async () => (await callsWith(page, "stop_stream")).length).toBe(3);
	await emitLifecycle(page, { kind: "foreground" });
	await expect.poll(async () => (await callsWith(page, "subscribe")).length).toBe(4);
});

test("cold start restores the last workspace, session and route, and handles deep links", async ({
	page,
}) => {
	const alpha = conversation("c1", "Alpha session");
	const beta = conversation("c2", "Beta session");
	await openCompact(page, {
		workspaceStates: {
			personal: workspaceState("personal", [alpha]),
			site: workspaceState("site", [beta]),
		},
		entries: {
			"personal/c1": [textEntry(1, "Alpha transcript")],
			"site/c2": [textEntry(2, "Beta transcript")],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("Alpha transcript");

	await emitLifecycle(page, { kind: "deep-link", url: "acornd://open/c/site/c2" });
	await expect(page.getByTestId("transcript")).toContainText("Beta transcript");
	await expect(page.locator(".mtitle")).toHaveText("Beta session");

	await emitLifecycle(page, { kind: "background" });
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("transcript")).toContainText("Beta transcript");
	await expect(page.locator(".mtitle")).toHaveText("Beta session");

	await emitLifecycle(page, { kind: "deep-link", url: "acornd://open/settings/secrets" });
	await expect(page.getByTestId("settings-secrets")).toBeVisible();
	await emitLifecycle(page, { kind: "background" });
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("settings-secrets")).toBeVisible();
});

test("native back closes an open sheet before popping the compact screen", async ({ page }) => {
	const first = conversation("c1", "Alpha session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState("personal", [first]) },
		entries: { "personal/c1": [textEntry(1, "Alpha transcript")] },
	});
	await page.getByTestId("compact-sessions").click();
	await expect(page.locator(".compact-sessions-screen")).toBeVisible();
	await page.getByTestId("compact-workspace-switcher").click();
	await expect(page.getByTestId("workspace-sheet")).toBeVisible();

	await emitBack(page);
	await expect(page.getByTestId("workspace-sheet")).toHaveCount(0);
	await expect(page.locator(".compact-sessions-screen")).toBeVisible();

	await emitBack(page);
	await expect(page.locator(".compact-sessions-screen")).toHaveCount(0);
	await expect(page.getByTestId("transcript")).toContainText("Alpha transcript");
});

test("narrow web uses history for compact screens and sheets close first on back", async ({
	page,
}) => {
	const first = conversation("c1", "Alpha session");
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "web",
		host: "web",
		layout: "compact",
		gateways: defaultGateways,
		activeId: "coding",
		session: {
			signedIn: true,
			setup: false,
			owner: "marcelo@waisman.dev",
			email: "marcelo@waisman.dev",
		},
		workspaceStates: { personal: workspaceState("personal", [first]) },
		entries: { "personal/c1": [textEntry(1, "Alpha transcript")] },
	});
	await openApp(page, "/");
	await expect(page.getByTestId("transcript")).toContainText("Alpha transcript");

	await page.getByTestId("compact-sessions").click();
	await expect(page.locator(".compact-sessions-screen")).toBeVisible();
	await expect.poll(() => new URL(page.url()).pathname).toBe("/sessions");

	await page.getByTestId("compact-workspace-switcher").click();
	await expect(page.getByTestId("workspace-sheet")).toBeVisible();
	await page.goBack();
	await expect(page.getByTestId("workspace-sheet")).toHaveCount(0);
	await expect(page.locator(".compact-sessions-screen")).toBeVisible();
	expect(new URL(page.url()).pathname).toBe("/sessions");

	await page.goBack();
	await expect(page.locator(".compact-sessions-screen")).toHaveCount(0);
	await expect(page.getByTestId("transcript")).toContainText("Alpha transcript");
});

test("mobile support bundle shows the shared receipt after the share sheet", async ({ page }) => {
	await openCompact(
		page,
		{ slice8: { supportReceipt: { kind: "shared" } } },
		"/?view=workspaces&workspace=acornd",
	);
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await page.getByTestId("workspace-row-acornd").click();
	await page.getByTestId("workspace-support-preview").click();
	const share = page.getByTestId("workspace-support-share");
	await expect(share).toHaveText("Share bundle");
	await share.click();
	await expect(page.getByTestId("workspace-support-sheet-path")).toHaveText("Shared bundle");
});

test("Tauri run completion sends the real notification fields", async ({ page }) => {
	const session = conversation("c1", "Notify session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState("personal", [session], { runsFailed: 0 }) },
		entries: { "personal/c1": [textEntry(1, "Existing transcript")] },
		sendScripts: {
			c1: [{ delayMs: 30, kind: "state", statePatch: { running: false } }],
		},
	});
	await page.getByTestId("composer-input").fill("Finish this run");
	await page.getByTestId("send").click();
	await expect
		.poll(async () =>
			(await callsWith(page, "notify_run_finished")).map((call) => call.args[0]),
		)
		.toEqual([
			{
				workspace: "personal",
				conversation: "c1",
				sessionTitle: "Notify session",
				outcome: "finished",
				durationSeconds: expect.any(Number),
			},
		]);
});
