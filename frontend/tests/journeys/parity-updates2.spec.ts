import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import {
	defaultSlice8UpdateStatus,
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
		agents: [],
		skills: [],
		admin: true,
		role: "owner",
		can: { makeRoom: true },
		...overrides,
	};
}

function workspaceState(conversations: unknown[] = [], canCreate = true) {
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
		...makeDefaults(),
		inherited: { model: true, thinking: true, agent: true },
		subagent: false,
		can: {
			makeRoom: true,
			create: canCreate,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: true,
		},
	};
}

function conversation(
	id: string,
	title: string,
	updatedAt: number,
	options: { running?: boolean; lastEntryId?: string } = {},
) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: options.running ?? false,
		lastEntryId: options.lastEntryId ?? `entry-${id}`,
		updatedAt,
		tokens: 0,
		cost: 0,
	};
}

async function openRealConsole(page: Page, options: FakeGatewayOptions) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: {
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
		},
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		...options,
	});
	await openApp(page);
}

async function openRemoteSettings(page: Page, options: FakeGatewayOptions = {}) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: {
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					authenticated: true,
					authTypes: ["api_key"],
					models: [{ id: "sonnet-4.5", name: "sonnet-4.5" }],
				},
			],
		},
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: workspaceState(),
		...options,
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.getByRole("button", { name: /Remote access/ }).click();
	await expect(page.getByTestId("remote-status")).toBeVisible();
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("release page lists releases, toggles pre-releases, opens a tag, renders notes and shows changes in between", async ({
	page,
}) => {
	await installFakeGateway(page, { kind: "tauri", savedGateway, slice8: {} });
	await openApp(page, "/?view=update");
	await expect(page.getByTestId("release-screen")).toBeVisible();
	await expect(page.getByTestId("release-state")).toContainText("Newer release: v0.14.4");
	await expect(page.getByTestId("release-row-v0.14.4")).toBeVisible();
	await expect(page.getByTestId("release-row-v0.14.3")).toBeVisible();
	await expect(page.getByTestId("release-row-v0.14.2")).toContainText("running");
	await expect(page.getByTestId("release-row-v0.15.0-rc.1")).toHaveCount(0);
	await expect(page.getByTestId("release-notes").locator("ul li")).toHaveCount(3);
	await expect(page.getByTestId("release-between")).toContainText("v0.14.3");
	await expect(page.getByTestId("release-between")).toContainText("Remote access details");
	expect(await callsWith(page, "update_releases")).toMatchObject([
		{ args: [{ includePrerelease: false, limit: 20 }] },
	]);
	expect(await callsWith(page, "update_release")).toEqual(
		expect.arrayContaining([{ method: "update_release", args: [{ tag: "v0.14.4" }] }]),
	);
	expect(await callsWith(page, "update_notes")).toEqual(
		expect.arrayContaining([{ method: "update_notes", args: [{ tags: ["v0.14.3"] }] }]),
	);

	await page.getByTestId("release-prerelease").click();
	await expect(page.getByTestId("release-row-v0.15.0-rc.1")).toBeVisible();
	expect((await callsWith(page, "update_releases")).at(-1)?.args[0]).toEqual({
		includePrerelease: true,
		limit: 20,
	});
	await page.getByTestId("release-row-v0.15.0-rc.1").click();
	await expect
		.poll(async () =>
			(await callsWith(page, "update_release")).some(
				(call) => (call.args[0] as { tag?: string }).tag === "v0.15.0-rc.1",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("release-card")).toContainText("v0.15.0-rc.1");
	await expect(page.getByTestId("release-notes")).toContainText("Preview build");
	await expect(page.getByTestId("release-between")).toContainText("v0.14.4");
});

test("release page sends clean-VM and stop drain from the active-run dialog, polls and restarts", async ({
	page,
}) => {
	await installFakeGateway(page, { kind: "tauri", savedGateway, slice8: {} });
	await openApp(page, "/?view=update");
	await expect(page.getByTestId("release-card")).toBeVisible();
	await page.getByTestId("release-vms-clean").click();
	await expect(page.getByTestId("release-vms-clean")).toHaveAttribute("aria-pressed", "true");
	await page.getByTestId("release-install").click();
	await expect(page.getByTestId("release-runs-dialog")).toBeVisible();
	await expect(page.getByTestId("release-runs-dialog")).toContainText("3 runs are active");
	await page.getByTestId("release-runs-cancel").click();
	await expect(page.getByTestId("release-runs-dialog")).toHaveCount(0);
	expect((await callsWith(page, "apply_update")).length).toBe(0);

	await page.getByTestId("release-install").click();
	await page.getByTestId("release-install-stop").click();
	await expect
		.poll(async () => (await callsWith(page, "apply_update")).at(-1)?.args[0])
		.toEqual({ tag: "v0.14.4", drain: "stop", cleanVMs: true });
	await expect(page.getByTestId("release-state")).toContainText("Restart pending");
	const beforePoll = (await callsWith(page, "update_status")).length;
	await expect
		.poll(async () => (await callsWith(page, "update_status")).length, { timeout: 6000 })
		.toBeGreaterThan(beforePoll);
	await page.getByTestId("release-restart").click();
	await expect.poll(async () => (await callsWith(page, "restart_update")).length).toBe(1);
});

test("release install without active runs waits for the drain", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		slice8: {
			updateStatus: {
				...defaultSlice8UpdateStatus,
				runsActive: false,
				runs: [],
			},
		},
	});
	await openApp(page, "/?view=update");
	await expect(page.getByTestId("release-card")).toBeVisible();
	await page.getByTestId("release-install").click();
	await expect
		.poll(async () => (await callsWith(page, "apply_update")).at(-1)?.args[0])
		.toEqual({ tag: "v0.14.4", drain: "wait", cleanVMs: false });
	await expect(page.getByTestId("release-runs-dialog")).toHaveCount(0);
});

test("release mark opens the update page from the console and a tag route loads that release", async ({
	page,
}) => {
	const state = workspaceState([
		conversation("1", "Update session", Date.now(), { lastEntryId: "e1" }),
	]);
	await page.addInitScript(() => {
		const count = Number(window.sessionStorage.getItem("p8-reloads") ?? "0");
		window.sessionStorage.setItem("p8-reloads", String(count + 1));
	});
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		slice8: {
			updateStatus: {
				...defaultSlice8UpdateStatus,
				runsActive: false,
				runs: [],
				available: true,
			},
		},
	});
	await expect(page.getByTestId("release-mark")).toBeVisible();
	await expect(page.getByTestId("release-mark")).toHaveAttribute("data-state", "available");
	await expect(page.getByTestId("release-mark")).toContainText("v0.14.4");
	await page.getByTestId("release-mark").click();
	await expect(page.getByTestId("release-screen")).toBeVisible();

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		slice8: {
			updateStatus: {
				...defaultSlice8UpdateStatus,
				available: false,
				latest: "v0.14.2",
				runsActive: false,
				runs: [],
			},
		},
	});
	await openApp(page, "/?view=update&tag=v0.14.3");
	await expect(page.getByTestId("release-card")).toContainText("v0.14.3");
	expect(
		(await callsWith(page, "update_release")).some(
			(call) => (call.args[0] as { tag?: string }).tag === "v0.14.3",
		),
	).toBe(true);
});

test("release mark shows restart pending and the page reloads when the new build answers", async ({
	page,
}) => {
	const state = workspaceState([
		conversation("1", "Update session", Date.now(), { lastEntryId: "e1" }),
	]);
	await page.addInitScript(() => {
		const count = Number(window.sessionStorage.getItem("p8-reloads") ?? "0");
		window.sessionStorage.setItem("p8-reloads", String(count + 1));
	});
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		slice8: {
			updateStatus: {
				...defaultSlice8UpdateStatus,
				runsActive: false,
				runs: [],
				restartRequired: true,
			},
			swapOnRestart: true,
		},
	});
	await expect(page.getByTestId("release-mark")).toHaveAttribute("data-state", "restart");
	await expect(page.getByTestId("release-mark")).toContainText("Restart");
	expect(await page.evaluate(() => window.sessionStorage.getItem("p8-reloads"))).toBe("1");
	await page.getByTestId("release-mark").click();
	await expect(page.getByTestId("release-state")).toContainText("Restart pending");
	await page.getByTestId("release-restart").click();
	await expect
		.poll(async () => await page.evaluate(() => window.sessionStorage.getItem("p8-reloads")), {
			timeout: 6000,
		})
		.not.toBe("1");
});

test("remote settings gate steps in order and show check failure as a door finding", async ({
	page,
}) => {
	await openRemoteSettings(page, {
		remote: { status: { configured: false, tokenStored: false } },
	});
	await expect(page.getByTestId("remote-zone")).toBeDisabled();
	await expect(page.getByTestId("remote-hostname")).toBeDisabled();
	await expect(page.getByTestId("remote-apply")).toBeDisabled();
	await expect(page.getByTestId("remote-check")).toBeDisabled();
	await expect(page.getByTestId("remote-token")).toHaveAttribute("type", "password");
	await expect(page.getByTestId("remote-token")).toHaveAttribute("dir", "ltr");
	await page.getByTestId("remote-token").fill("cf-token");
	await page.getByTestId("remote-preview").click();
	await expect(page.getByTestId("remote-zone")).toHaveValue("acornd.app");
	await expect(page.getByTestId("remote-zone")).toBeEnabled();
	await page.getByTestId("remote-hostname").fill("console");
	await expect(page.getByTestId("remote-apply")).toBeEnabled();

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: {
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					authenticated: true,
					authTypes: ["api_key"],
					models: [{ id: "sonnet-4.5", name: "sonnet-4.5" }],
				},
			],
		},
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: workspaceState(),
		remote: {
			status: {
				configured: true,
				tokenStored: true,
				hostname: "console.acornd.app",
				audience: "audience-acornd",
				tunnel: "connected",
				restartRequired: false,
			},
			checkError: "gateway: door check timed out",
		},
	});
	await openApp(page, "/?view=settings");
	await page.getByRole("button", { name: /Remote access/ }).click();
	await expect(page.getByTestId("remote-tunnel")).toHaveText("the tunnel is connected");
	await expect(
		page.getByText("The console serves the door, and the tunnel is connected."),
	).toBeVisible();
	await expect(page.getByTestId("remote-open-hostname")).toHaveText("Open console.acornd.app");
	await page.getByTestId("remote-open-hostname").click();
	await expect
		.poll(async () => (await callsWith(page, "open_url")).at(-1)?.args[0])
		.toEqual({ url: "https://console.acornd.app" });
	await page.getByTestId("remote-check").click();
	await expect(page.getByTestId("remote-check-result")).toContainText(
		"gateway: door check timed out",
	);
	await expect(page.getByTestId("remote-check-result")).toContainText("not guarded");
	await expect(page.getByTestId("remote-action-error")).toHaveCount(0);
});

test("remote settings wait for Cloudflare and then open the door anyway after ten polls", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: {
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					authenticated: true,
					authTypes: ["api_key"],
					models: [{ id: "sonnet-4.5", name: "sonnet-4.5" }],
				},
			],
		},
		providerAllowlist: { anthropic: ["sonnet-4.5"] },
		providerState: workspaceState(),
		remote: {
			status: {
				configured: true,
				tokenStored: true,
				hostname: "acornd.waisman.dev",
				audience: "audience-acornd",
				restartRequired: true,
			},
			check: {
				guarded: false,
				status: 0,
				login: "https://acornd.cloudflareaccess.com/cdn-cgi/access/login?kid=someone-else",
				keys: false,
				detail: "not published",
			},
		},
	});
	await page.clock.install();
	await openApp(page, "/?view=settings");
	await page.getByRole("button", { name: /Remote access/ }).click();
	const enable = page.getByTestId("remote-enable");
	await expect(enable).toBeDisabled();
	await expect(enable).toContainText("Waiting for Cloudflare…");
	await page.clock.runFor(31_000);
	await expect(enable).toContainText("Open it anyway");
	await expect(enable).toBeEnabled();
	const checks = (await callsWith(page, "remote_check")).length;
	expect(checks).toBeGreaterThanOrEqual(2);
	await enable.click();
	await expect.poll(async () => (await callsWith(page, "remote_enable")).length).toBe(1);
});

test("session rail marks unread and stale runs, groups dates, offers Secrets and hides New session for guests", async ({
	page,
}) => {
	const now = Date.now();
	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	yesterday.setHours(12, 0, 0, 0);
	const thisWeek = new Date();
	thisWeek.setDate(thisWeek.getDate() - 3);
	thisWeek.setHours(12, 0, 0, 0);
	const older = new Date();
	older.setDate(older.getDate() - 12);
	older.setHours(12, 0, 0, 0);
	const conversations = [
		conversation("1", "Active session", now, { lastEntryId: "e1" }),
		conversation("2", "Unread session", now, { lastEntryId: "e2" }),
		conversation("3", "Stale run", now - 2 * 3_600_000, {
			running: true,
			lastEntryId: "e3",
		}),
		conversation("4", "Yesterday session", yesterday.getTime(), { lastEntryId: "e4" }),
		conversation("5", "This week session", thisWeek.getTime(), { lastEntryId: "e5" }),
		conversation("6", "Older session", older.getTime(), { lastEntryId: "e6" }),
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState(conversations) },
	});
	await expect(page.getByTestId("conversation-1")).toBeVisible();
	await expect(page.locator(".grp")).toContainText(["Today", "Yesterday", "This week", "Older"]);
	await expect(page.getByTestId("unread-2")).toBeVisible();
	await expect(page.getByTestId("conversation-3").locator(".dot.stale")).toBeVisible();
	await expect(page.getByTestId("conversation-3")).toContainText("2h");

	await page.getByTestId("conversation-2").click();
	await expect(page.getByTestId("unread-2")).toHaveCount(0);
	const seen = await page.evaluate(() => window.localStorage.getItem("acornd.seen"));
	expect(JSON.parse(seen ?? "{}")).toMatchObject({ "2": "e2" });

	await page.getByTestId("session-menu-2").click();
	await expect(page.getByTestId("session-menu")).toBeVisible();
	await page.getByTestId("session-menu-secrets").click();
	await expect
		.poll(async () => (await callsWith(page, "open_window")).at(-1)?.args[0])
		.toEqual({ name: "settings" });

	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([], false) },
	});
	await expect(page.getByTestId("empty-console")).toBeVisible();
	await expect(page.getByTestId("new-session")).toHaveCount(0);
	await expect(page.getByTestId("empty-new-session")).toHaveCount(0);
});

test("compact sessions show unread and stale marks, grouping, Secrets and no New session for guests", async ({
	page,
}) => {
	const now = Date.now();
	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	yesterday.setHours(12, 0, 0, 0);
	const thisWeek = new Date();
	thisWeek.setDate(thisWeek.getDate() - 3);
	thisWeek.setHours(12, 0, 0, 0);
	const older = new Date();
	older.setDate(older.getDate() - 12);
	older.setHours(12, 0, 0, 0);
	const conversations = [
		conversation("1", "Active session", now, { lastEntryId: "e1" }),
		conversation("2", "Unread session", now, { lastEntryId: "e2" }),
		conversation("3", "Stale run", now - 2 * 3_600_000, {
			running: true,
			lastEntryId: "e3",
		}),
		conversation("4", "Yesterday session", yesterday.getTime(), { lastEntryId: "e4" }),
		conversation("5", "This week session", thisWeek.getTime(), { lastEntryId: "e5" }),
		conversation("6", "Older session", older.getTime(), { lastEntryId: "e6" }),
	];
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState(conversations) },
	});
	await openApp(page);
	await page.getByTestId("compact-sessions").click();
	await expect(page.getByTestId("compact-sessions")).toBeVisible();
	await expect(page.locator(".msec-h")).toContainText([
		"Today",
		"Yesterday",
		"This week",
		"Older",
	]);
	await expect(page.getByTestId("conversation-2").locator(".dot.unread")).toBeVisible();
	await expect(page.getByTestId("conversation-3").locator(".dot.stale")).toBeVisible();
	await page.getByTestId("session-menu-2").click();
	await expect(page.getByTestId("session-menu-sheet")).toBeVisible();
	await page.getByTestId("session-menu-secrets").click();
	await expect(page.getByTestId("settings-secrets")).toBeVisible();
	await expect
		.poll(async () => (await callsWith(page, "list_secrets")).at(-1)?.args[0])
		.toEqual({ workspace: "personal" });

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState([], false) },
	});
	await openApp(page);
	await expect(page.getByTestId("empty-console")).toBeVisible();
	await expect(page.getByTestId("empty-new-session")).toHaveCount(0);
	await page.getByTestId("compact-sessions").click();
	await expect(page.getByTestId("compact-sessions")).toBeVisible();
	await expect(page.getByTestId("new-session")).toHaveCount(0);
});

test("rail width and collapse persist in browser storage across reloads", async ({ page }) => {
	const state = workspaceState([
		conversation("1", "Rail session", Date.now(), { lastEntryId: "e1" }),
	]);
	await openRealConsole(page, { workspaceStates: { personal: state } });
	await expect(page.getByTestId("conversation-1")).toBeVisible();
	const resizer = page.getByTestId("rail-resizer");
	await expect(resizer).toHaveAttribute("aria-valuenow", "272");
	await resizer.focus();
	await page.keyboard.press("ArrowRight");
	await expect(resizer).toHaveAttribute("aria-valuenow", "288");
	expect(
		await page
			.locator(".app")
			.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--rail-width")),
	).toBe("288px");
	const widthStored = await page.evaluate(() =>
		JSON.parse(window.localStorage.getItem("acornd.ui.railWidth") ?? "null"),
	);
	expect(widthStored).toBe(288);
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("rail-resizer")).toHaveAttribute("aria-valuenow", "288");

	await page.getByTestId("rail-collapse").click();
	await expect(page.getByTestId("rail-expand")).toBeVisible();
	await expect(page.locator(".rail")).toHaveClass(/collapsed/);
	const collapsedStored = await page.evaluate(() =>
		JSON.parse(window.localStorage.getItem("acornd.ui.railCollapsed") ?? "null"),
	);
	expect(collapsedStored).toBe(true);
	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("rail-expand")).toBeVisible();
	await expect(page.locator(".rail")).toHaveClass(/collapsed/);
	await page.getByTestId("rail-expand").click();
	await expect(page.getByTestId("rail-collapse")).toBeVisible();
	await expect(page.locator(".rail")).not.toHaveClass(/collapsed/);
	const uncollapsed = await page.evaluate(() =>
		JSON.parse(window.localStorage.getItem("acornd.ui.railCollapsed") ?? "null"),
	);
	expect(uncollapsed).toBe(false);
});
