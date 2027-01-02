import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo, LayoutMode } from "../../src/bridge";
import { defaultHostCapabilities } from "../../src/capabilities";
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

function conversation(
	id: string,
	title: string,
	options: { running?: boolean; hidden?: boolean } = {},
) {
	return {
		id,
		title,
		root: true,
		hidden: options.hidden ?? false,
		running: options.running ?? false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 120,
		cost: 0.42,
	};
}

function workspace(personal = true) {
	return {
		name: "personal",
		title: "Personal",
		kind: personal ? "personal" : "room",
		personal,
		running: true,
		status: "ready",
		members: [{ email: "marcelo@waisman.dev", role: "owner" }],
	};
}

function workspaceState(
	conversations: ReturnType<typeof conversation>[],
	options: { draft?: unknown; running?: boolean } = {},
) {
	const active = conversations[0];
	return {
		workspace: workspace(),
		workspaces: [workspace()],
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
		agents: [{ name: "general", description: "default", source: "built-in", layer: "global" }],
		subagent: false,
		admin: true,
		role: "owner",
		...(options.draft === undefined ? {} : { draft: options.draft }),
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

async function openCompact(
	page: Page,
	options: FakeGatewayOptions = {},
	path = "/",
): Promise<void> {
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

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

async function setLayout(page: Page, mode: LayoutMode): Promise<void> {
	await page.evaluate((next) => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { setLayout: (value: LayoutMode) => void };
			}
		).__ACORND_TEST_GATEWAY__;
		control?.setLayout(next);
	}, mode);
}

test("compact console shows waking, empty and workspace error states", async ({ page }) => {
	const first = conversation("c1", "Empty session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing transcript")] },
		gates: ["load_workspace:personal"],
	});
	await expect(page.getByTestId("workspace-waking")).toContainText("Opening Personal");
	await releaseFakeGate(page, "load_workspace:personal");
	await expect(page.getByTestId("transcript")).toContainText("Existing transcript");

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState([]) },
	});
	await openApp(page);
	await expect(page.getByTestId("empty-console")).toContainText("No sessions yet");
	await page.getByTestId("empty-new-session").click();
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(1);

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		workspaceStates: { personal: workspaceState([first]) },
		loadWorkspaceErrors: { personal: "gateway is offline" },
	});
	await openApp(page);
	await expect(page.getByTestId("workspace-error")).toContainText("gateway is offline");
	const before = (await callsWith(page, "load_workspace")).length;
	await page.getByTestId("workspace-error").getByRole("button", { name: "Retry" }).click();
	await expect
		.poll(async () => (await callsWith(page, "load_workspace")).length)
		.toBeGreaterThan(before);
});

test("compact sessions close button returns to the selected session and header fits the phone width", async ({
	page,
}) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	const hamburger = page.getByTestId("compact-sessions");
	await expect(hamburger.locator(".hamb i")).toHaveCount(3);
	const hamburgerBox = await hamburger.boundingBox();
	expect(hamburgerBox).not.toBeNull();
	await hamburger.click();
	await page.getByTestId("conversation-c2").click();
	await expect(page.locator(".mtitle")).toHaveText("Second session");
	await expect(page.getByTestId("transcript")).toContainText("Second transcript");
	const selectionsBefore = (await callsWith(page, "select_conversation")).length;

	await page.getByTestId("compact-sessions").click();
	const close = page.getByTestId("compact-sessions-close");
	await expect(close).toBeVisible();
	await expect(close).toHaveAttribute("aria-label", "Close sessions");
	await expect(close.locator("svg")).toHaveCount(1);
	const closeBoxAtRest = await close.boundingBox();
	expect(closeBoxAtRest).not.toBeNull();
	expect(Math.abs(closeBoxAtRest!.x - hamburgerBox!.x)).toBeLessThan(2);
	expect(Math.abs(closeBoxAtRest!.y - hamburgerBox!.y)).toBeLessThan(2);
	await expect(page.getByTestId("compact-sessions-menu")).toHaveCount(0);
	await expect(page.getByRole("menuitem", { name: "Gateways…" })).toHaveCount(0);

	await page.setViewportSize({ width: 360, height: 800 });
	const header = page.locator(".compact-sessions-head");
	const headerBox = await header.boundingBox();
	expect(headerBox).not.toBeNull();
	expect(headerBox!.x).toBeGreaterThanOrEqual(0);
	expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(360);
	expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
		true,
	);
	const controls = [
		page.getByTestId("compact-workspace-switcher"),
		page.getByTestId("settings-open"),
		close,
	];
	for (const control of controls) {
		const box = await control.boundingBox();
		expect(box).not.toBeNull();
		expect(box!.x).toBeGreaterThanOrEqual(0);
		expect(box!.x + box!.width).toBeLessThanOrEqual(360);
	}
	const closeBox = await close.boundingBox();
	expect(closeBox!.width).toBeGreaterThanOrEqual(40);
	expect(closeBox!.height).toBeGreaterThanOrEqual(40);
	const workspaceBox = await page.getByTestId("compact-workspace-switcher").boundingBox();
	expect(workspaceBox).not.toBeNull();
	expect(closeBox!.x).toBeLessThan(workspaceBox!.x);

	await page.setViewportSize({ width: 390, height: 844 });
	await close.click();
	await expect(page.locator(".compact-sessions-screen")).toHaveCount(0);
	await expect(page.locator(".mtitle")).toHaveText("Second session");
	await expect(page.getByTestId("transcript")).toContainText("Second transcript");
	expect((await callsWith(page, "select_conversation")).length).toBe(selectionsBefore);
});

test("compact header keeps the workspace status icon beside a long name", async ({ page }) => {
	const long = {
		...workspace(),
		title: "Marketing and research shared workspace for the whole company",
	};
	const chat = conversation("c1", "First session");
	await openCompact(page, {
		workspaceStates: {
			personal: { ...workspaceState([chat]), workspace: long, workspaces: [long] },
		},
	});
	const line = page.locator(".compact-console-screen .msub");
	await expect(line).toHaveAttribute("title", "personal · ready");
	await expect(line.locator(".mav.ok")).toBeInViewport({ ratio: 1 });
	expect(await line.locator(".n").evaluate((name) => name.scrollWidth > name.clientWidth)).toBe(
		true,
	);

	// Touch has no hover: the same words are two taps away.
	await page.getByTestId("compact-sessions").click();
	const switcher = page.getByTestId("compact-workspace-switcher");
	await expect(switcher).toHaveAttribute("title", "personal · ready");
	await switcher.click();
	await expect(page.getByTestId("workspace-option-personal")).toContainText("personal · ready");
});

test("compact sessions lists, searches, shows hidden, restores and starts a new session", async ({
	page,
}) => {
	const first = conversation("c1", "Visible alpha");
	const second = conversation("c2", "Visible beta");
	const hidden = conversation("c3", "Hidden notes", { hidden: true });
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first, second, hidden]) },
		entries: {
			"personal/c1": [textEntry(1, "Alpha transcript")],
			"personal/c2": [textEntry(2, "Beta transcript")],
		},
	});
	await page.getByTestId("compact-sessions").click();
	await expect(page.getByTestId("compact-sessions")).toBeVisible();
	await expect(page.getByTestId("conversation-c1")).toContainText("Visible alpha");
	await page.getByLabel("Search sessions").fill("beta");
	await expect(page.getByTestId("conversation-c1")).toHaveCount(0);
	await expect(page.getByTestId("conversation-c2")).toBeVisible();
	await page.getByLabel("Search sessions").fill("");
	await page.getByTestId("hidden-filter").click();
	await expect(page.getByTestId("hidden-c3")).toContainText("Hidden notes");
	await page.getByTestId("restore-c3").click();
	await expect
		.poll(async () =>
			(await callsWith(page, "hide_conversation")).some(
				(call) =>
					(call.args[0] as { conversation?: string; hidden?: boolean }).conversation ===
						"c3" && (call.args[0] as { hidden?: boolean }).hidden === false,
			),
		)
		.toBe(true);
	await page.getByTestId("hidden-filter").click();
	await page.getByTestId("conversation-c2").click();
	await expect(page.locator(".mtitle")).toHaveText("Visible beta");
	await expect(page.getByTestId("transcript")).toContainText("Beta transcript");

	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("compact-workspace-switcher").click();
	await expect(page.getByTestId("workspace-sheet")).toBeVisible();
	await expect(page.getByTestId("workspace-switch-gateway")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.getByTestId("new-session").click();
	await expect.poll(async () => (await callsWith(page, "create_conversation")).length).toBe(1);
});

test("compact console runs, queues, steers, cancels queued rows, stops and wraps with compact sheets", async ({
	page,
}) => {
	const running = conversation("c1", "Running session", { running: true });
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([running]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 20,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries: [textEntry(1, "Existing")],
							docs: {
								"pi.inbox": {
									items: [
										{ id: "u1", mode: "followUp", content: "Wait please" },
										{ id: "u2", mode: "steer", content: "Now please" },
									],
								},
							},
						},
					},
				},
			],
		},
		gates: ["withdraw_submission"],
	});
	const input = page.getByTestId("composer-input");
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await expect(page.getByTestId("queued-cancel-u1")).toBeVisible();
	await page.getByTestId("queued-cancel-u1").click();
	await expect.poll(async () => (await callsWith(page, "withdraw_submission")).length).toBe(1);
	await releaseFakeGate(page, "withdraw_submission");
	await expect(page.getByTestId("queued-u1")).toHaveCount(0);

	await input.fill("Steer this");
	await page.getByTestId("steer-send").click();
	await expect(input).toHaveValue("");
	await input.fill("Queue this");
	await page.getByTestId("queue-send").click();
	await expect
		.poll(async () => {
			const sends = await callsWith(page, "send_message");
			return sends.map((call) => call.args[0]);
		})
		.toEqual(
			expect.arrayContaining([
				expect.objectContaining({ text: "Steer this", whenBusy: "steer" }),
				expect.objectContaining({ text: "Queue this", whenBusy: "followUp" }),
			]),
		);
	await page.getByTestId("composer-stop").click();
	await expect.poll(async () => (await callsWith(page, "abort_conversation")).length).toBe(1);

	await page.getByTestId("compact-session-menu").click();
	const menu = page.getByTestId("session-menu-sheet");
	await expect(menu).toBeVisible();
	await menu.getByRole("menuitem", { name: "Rename" }).click();
	await expect(page.getByTestId("rename-sheet")).toBeVisible();
	await page.getByTestId("rename-input").fill("Renamed compact");
	await page.getByTestId("rename-save").click();
	await expect
		.poll(async () => {
			const calls = await callsWith(page, "rename_conversation");
			return calls.at(-1)?.args[0];
		})
		.toMatchObject({ title: "Renamed compact" });

	await page.getByTestId("compact-session-menu").click();
	await page
		.getByTestId("session-menu-sheet")
		.getByRole("menuitem", { name: "Compact…" })
		.click();
	await expect(page.getByTestId("compact-sheet")).toBeVisible();
	await expect(page.getByTestId("compact-sheet")).toContainText("entries");
	await page.getByTestId("compact-cancel").click();
	await expect(page.getByTestId("compact-sheet")).toHaveCount(0);

	await page.getByTestId("inspector-toggle").click();
	await expect(page.getByTestId("inspector-sheet")).toBeVisible();
	await expect(page.getByTestId("inspector")).toContainText("Usage");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("inspector-sheet")).toHaveCount(0);
});

test("compact composer inserts newline on Enter, guards IME and sends with the button", async ({
	page,
}) => {
	const first = conversation("c1", "Composer session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Composing");
	await input.dispatchEvent("keydown", {
		key: "Enter",
		code: "Enter",
		keyCode: 229,
		isComposing: true,
	});
	await page.waitForTimeout(30);
	expect(await callsWith(page, "send_message")).toHaveLength(0);
	await input.fill("Line one");
	await input.press("Enter");
	await input.type("Line two");
	await expect(input).toHaveValue("Line one\nLine two");
	expect(await callsWith(page, "send_message")).toHaveLength(0);
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
	await expect
		.poll(async () => (await callsWith(page, "send_message")).map((call) => call.args[0]))
		.toContainEqual(expect.objectContaining({ text: "Line one\nLine two" }));
	expect(
		(await callsWith(page, "send_message")).every(
			(call) => (call.args[0] as { conversation?: string }).conversation === "c1",
		),
	).toBe(true);
});

test("compact attachments upload, save draft and send", async ({ page }) => {
	const first = conversation("c1", "Upload session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		gates: ["upload_attachment:notes.md"],
	});
	await page.getByTestId("attach-input").setInputFiles({
		name: "notes.md",
		mimeType: "text/markdown",
		buffer: Buffer.from("hello"),
	});
	await expect(page.locator(".att").filter({ hasText: "notes.md" })).toContainText("uploading");
	await releaseFakeGate(page, "upload_attachment:notes.md");
	await expect(page.locator(".att").filter({ hasText: "notes.md" })).toContainText("5 B");
	const input = page.getByTestId("composer-input");
	await input.fill("See notes");
	await expect
		.poll(
			async () => {
				const calls = await callsWith(page, "save_draft");
				return calls.at(-1)?.args[0];
			},
			{ timeout: 2500 },
		)
		.toMatchObject({
			text: "See notes",
			attachments: [expect.objectContaining({ name: "notes.md" })],
		});
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
	await expect(page.locator(".att")).toHaveCount(0);
	const sends = await callsWith(page, "send_message");
	expect(sends.at(-1)?.args[0]).toMatchObject({
		text: "See notes",
		attachments: [expect.any(String)],
	});
});

test("compact combined picker sheet changes model, effort and agent", async ({ page }) => {
	const first = conversation("c1", "Picker session");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	const chip = page.getByTestId("composer-summary-chip");
	await expect(chip).toContainText("general · sonnet-4.5 · medium");
	await chip.click();
	await expect(page.getByTestId("composer-sheet")).toBeVisible();
	await expect(page.getByTestId("composer-sheet")).toContainText("Agent");
	await expect(page.getByTestId("composer-sheet")).toContainText("Model");
	await expect(page.getByTestId("composer-sheet")).toContainText("Effort");
	await page.getByTestId("model-option-opus-4.5").click();
	await expect
		.poll(async () => (await callsWith(page, "set_conversation_agent")).length)
		.toBeGreaterThan(0);
	await expect(chip).toContainText("opus-4.5");
	await page.getByTestId("effort-high").click();
	await expect(chip).toContainText("high");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("composer-sheet")).toHaveCount(0);
	await chip.click();
	await page.getByTestId("agent-option-general").click();
	await expect(chip).toBeVisible();
});

test("compact settings list opens real panes with counts and actions", async ({ page }) => {
	const first = conversation("c1", "Settings session");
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
	await openCompact(
		page,
		{
			workspaceStates: { personal: workspaceState([first]) },
			entries: { "personal/c1": [textEntry(1, "Existing")] },
			providerCatalog,
			providerAllowlist: { anthropic: ["sonnet-4.5"] },
		},
		"/?view=settings",
	);
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("settings-pane-defaults")).toBeVisible();
	await expect(page.getByTestId("settings-pane-agents")).toHaveCount(0);
	await page.getByTestId("settings-pane-defaults").click();
	await expect(page.getByTestId("settings-defaults")).toBeVisible();
	await expect(page.getByTestId("default-model-select")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-models").click();
	await expect(page.getByTestId("settings-models")).toBeVisible();
	await expect(page.getByTestId("provider-select-anthropic")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-secrets").click();
	await expect(page.getByTestId("secret-add")).toBeVisible();
	await expect(page.getByText("GITHUB_TOKEN").first()).toBeVisible();
	await page.getByTestId("secret-add").click();
	await expect(page.getByTestId("secret-form")).toBeVisible();
	await page.getByTestId("secret-cancel").click();
	await expect(page.getByTestId("secret-form")).toHaveCount(0);
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-people").click();
	await expect(page.getByText("marcelo@waisman.dev").first()).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-remote").click();
	await expect(page.getByTestId("remote-status")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("settings-pane-updates").click();
	await expect(page.getByTestId("update-status")).toBeVisible();
	await expect(page.getByTestId("update-install")).toBeVisible();
});

test("compact models open a provider screen that browser Back leaves", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "web",
		layout: "compact",
		host: "web",
		session: { signedIn: true, setup: false, email: "marcelo@waisman.dev" },
		workspaceStates: { personal: workspaceState([]) },
		providerCatalog: {
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					authenticated: false,
					authTypes: ["api_key", "oauth"],
					models: [{ id: "sonnet-4.5", name: "sonnet-4.5" }],
				},
				{
					id: "openai",
					name: "OpenAI",
					authenticated: true,
					authType: "api_key",
					authTypes: ["api_key"],
					models: [
						{ id: "gpt-5.2", name: "gpt-5.2" },
						{ id: "o4-mini", name: "o4-mini" },
					],
				},
			],
		},
		providerAllowlist: { openai: ["gpt-5.2"] },
	});
	await openApp(page, "/settings");
	await page.getByTestId("settings-pane-models").click();
	await page.getByTestId("provider-search").fill("open");
	await expect(page.getByTestId("provider-select-anthropic")).toHaveCount(0);
	await page.getByTestId("provider-select-openai").click();

	await expect.poll(() => new URL(page.url()).pathname).toBe("/settings/models/openai");
	await expect(page.locator(".mtitle")).toHaveText("OpenAI");
	await expect(page.getByText("1 of 2 allowed")).toBeVisible();
	await page.getByRole("switch", { name: "Allow o4-mini" }).click();
	await expect(page.getByText("2 of 2 allowed")).toBeVisible();
	await page.getByTestId("provider-sign-out").click();
	await page.getByTestId("provider-sign-out-cancel").click();
	await expect(page.getByTestId("provider-sign-out")).toBeVisible();

	await page.goBack();
	await expect(page.getByTestId("provider-search")).toHaveValue("open");
	await expect(page.getByTestId("provider-select-openai")).toContainText("2 of 2");
	expect(new URL(page.url()).pathname).toBe("/settings/models");
	await page.goForward();
	await expect(page.locator(".mtitle")).toHaveText("OpenAI");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.getByTestId("provider-search")).toBeVisible();

	await page.goto("/settings/models/anthropic");
	await expect(page.locator(".mtitle")).toHaveText("Anthropic");
	await expect(page.getByTestId("provider-connect")).toBeVisible();
});

test("compact workspaces list, detail, members and support sheet work", async ({ page }) => {
	await openCompact(page, {}, "/?view=workspaces&workspace=acornd");
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await expect(page.getByTestId("workspace-row-acornd")).toBeVisible();
	const input = page.getByLabel("New workspace name");
	await input.fill("Docs Site");
	await page.getByTestId("create-workspace").click();
	await expect(page.getByTestId("workspace-detail")).toBeVisible();
	await expect(page.getByTestId("workspace-title")).toHaveValue("Docs Site");
	expect((await callsWith(page, "create_workspace")).at(-1)?.args[0]).toEqual({
		body: { name: "docs-site", title: "Docs Site", engine: "bwrap" },
	});
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("workspace-row-acornd").click();
	await expect(page.getByTestId("workspace-detail")).toBeVisible();
	await expect(page.getByTestId("workspace-title")).toHaveValue("acornd");
	await page.getByTestId("workspace-title").fill("Acorn");
	await page.getByTestId("workspace-save").click();
	await expect
		.poll(async () => (await callsWith(page, "update_workspace")).length)
		.toBeGreaterThan(0);
	await page.getByRole("switch", { name: "Keep running when nobody watches" }).click();
	await expect
		.poll(async () =>
			(await callsWith(page, "update_workspace")).some(
				(call) =>
					(call.args[0] as { patch?: { keep_alive?: boolean } }).patch?.keep_alive ===
					true,
			),
		)
		.toBe(true);
	await page.getByTestId("workspace-invite-input").fill("ana@example.com");
	await page.getByTestId("workspace-invite").click();
	await expect(page.getByText("ana@example.com")).toBeVisible();
	await page.getByTestId(`workspace-remove-ana@example.com`).click();
	await expect(page.getByText("ana@example.com")).toHaveCount(0);
	await page.getByTestId("workspace-support-preview").click();
	await expect(page.getByTestId("workspace-support-panel")).toContainText("workspace/state.json");
	await page.getByTestId("workspace-support-share").click();
	await expect(page.getByTestId("workspace-support-sheet-path")).toContainText("Saved to");
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("workspace-row-site").click();
	await page.getByTestId("forget-workspace").click();
	await expect.poll(async () => (await callsWith(page, "remove_workspace")).length).toBe(1);
});

test("compact runs cards filter, search, refresh and show errors/empty", async ({ page }) => {
	await openCompact(
		page,
		{
			slice8: {
				runs: [
					{
						workspace: "acornd",
						conversationId: "conv-1",
						title: "Refactor the SSE hub",
						running: true,
						updatedAt: Date.UTC(2026, 0, 2, 14, 2, 11),
						tokens: 12300,
						cost: 0.42,
						model: "sonnet-4.5",
						thinking: "medium",
					},
					{
						workspace: "site",
						conversationId: "conv-2",
						title: "Budget page: images",
						running: false,
						updatedAt: Date.UTC(2026, 0, 2, 14, 3, 14),
						tokens: 5400,
						cost: 0.19,
						model: "haiku-4.5",
					},
				],
			},
		},
		"/?view=runs",
	);
	await expect(page.getByTestId("runs")).toBeVisible();
	await expect(page.getByTestId("run-acornd-conv-1")).toContainText("Refactor the SSE hub");
	await expect(page.getByTestId("run-site-conv-2")).toContainText("not running");
	await page.getByRole("button", { name: /site/ }).click();
	await expect(page.getByTestId("run-acornd-conv-1")).toHaveCount(0);
	await page.getByLabel("Filter runs").fill("zzz");
	await expect(page.getByText("No runs match")).toBeVisible();
	await page.getByLabel("Filter runs").fill("");
	await page.getByRole("button", { name: /All/ }).click();
	const before = (await callsWith(page, "list_runs")).length;
	await page.getByTestId("runs-refresh").click();
	await expect
		.poll(async () => (await callsWith(page, "list_runs")).length)
		.toBeGreaterThan(before);

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		slice8: { errors: { listRuns: "gateway is offline" } },
	});
	await openApp(page, "/?view=runs");
	await expect(page.getByTestId("runs-error")).toContainText("gateway is offline");
	await page.getByTestId("runs-retry").click();

	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		slice8: { runs: [] },
	});
	await openApp(page, "/?view=runs");
	await expect(page.getByText("No runs running")).toBeVisible();
});

test("compact gateways list, detail, connect errors, switch and forget work", async ({ page }) => {
	await openCompact(page, { gateways: defaultGateways }, "/?view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("gateway-row-coding")).toContainText("coding");
	await page.getByTestId("gateway-row-home").click();
	await expect(page.getByTestId("gateway-detail-address")).toContainText(
		"http://192.168.50.86:7777",
	);
	await page.getByTestId("gateway-check").click();
	await expect.poll(async () => (await callsWith(page, "check_gateway")).length).toBe(1);
	await page.getByTestId("gateway-replace-token").click();
	await page.getByTestId("gateway-new-token").fill("new-token");
	await page.getByTestId("gateway-save-token").click();
	await expect.poll(async () => (await callsWith(page, "replace_token")).length).toBe(1);
	await page.getByTestId("gateway-switch").click();
	await expect(page.getByTestId("gateway-row-home")).toContainText("active");
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-sheet")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-email")).toBeVisible();
	await page.getByTestId("gateway-connect-method-token").click();
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText("Address is required");
	await page.getByLabel("Gateway name").fill("lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByLabel("Token or setup code").fill("good-token");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-row-lab")).toBeVisible();
	await page.getByTestId("gateway-row-home").click();
	await page.getByTestId("gateway-forget").click();
	await expect(page.getByTestId("gateway-row-home")).toHaveCount(0);
});

test("compact onboarding connects, claims with errors, connects provider and finishes", async ({
	page,
}) => {
	const providerCatalog = {
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: false,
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
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "compact",
		host: "mobile",
		session: { setup: true, setupCode: "K7QM-2XPD" },
		providerCatalog,
		providerAllowlist: {},
		providerState: workspaceState([]),
		providerAuthScripts: {
			"anthropic:api_key": [
				{
					immediate: true,
					event: {
						kind: "prompt",
						promptId: "p1",
						promptType: "secret",
						message: "API key",
						placeholder: "sk-...",
					},
				},
				// The answer click must land before done, even on a loaded parallel worker.
				{ delayMs: 600, event: { kind: "done", providerId: "anthropic" } },
			],
		},
		claimErrors: { wrongCode: "that is not this install's setup code" },
	});
	await openApp(page, "/?view=onboarding");
	await expect(page.getByTestId("compact-onboarding")).toBeVisible();
	await page.getByTestId("onboarding-connect-method-token").click();
	await page.getByLabel("Install address").fill("https://fresh.example.ts.net");
	await page.getByLabel("Token or setup code").fill("K7QM-2XPD");
	await page.getByTestId("onboarding-connect-submit").click();
	await expect(page.getByRole("heading", { name: "Claim this install" })).toBeVisible();
	await page.getByLabel("Setup code").fill("AAAA-AAAA");
	await page.getByLabel("Admin email").fill("marcelo@example.com");
	await page.getByLabel("Name").fill("Marcelo");
	await page.getByLabel("Password").fill("marcelo password");
	await page.getByTestId("onboarding-claim-submit").click();
	await expect(page.getByTestId("onboarding-claim-error")).toContainText("setup code");
	await page.getByLabel("Setup code").fill("K7QM-2XPD");
	await page.getByTestId("onboarding-claim-submit").click();
	await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await page.getByRole("button", { name: "Skip" }).first().click();
	await expect(page.getByRole("heading", { name: "Connect a provider" })).toBeVisible();
	await page.getByTestId("onboarding-provider-connect-anthropic").click();
	await expect(page.getByTestId("provider-login-dialog")).toBeVisible();
	await expect(page.getByTestId("provider-method-api_key")).toHaveCount(0);
	await page.getByLabel("API key").fill("sk-test");
	await page.getByTestId("provider-prompt-answer").click();
	await expect(page.getByTestId("provider-auth-done")).toHaveText("Anthropic connected.");
	await page.getByTestId("provider-auth-close").click();
	await page.getByTestId("onboarding-provider-continue").click();
	await expect(page.getByRole("heading", { name: "Allow models" })).toBeVisible();
	await page.getByTestId("onboarding-models-done").click();
	await expect(page.getByRole("heading", { name: "Connected" })).toBeVisible();
});

test("compact onboarding reports connect wrong token and unreachable address", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "compact",
		host: "mobile",
		session: { setup: false, signedIn: false, probeError: undefined },
		connectErrors: { badToken: "that is not this install's token" },
	});
	// Open onboarding directly: probe is bypassed by the compact route.
	await openApp(page, "/?view=onboarding");
	await page.getByTestId("onboarding-connect-method-token").click();
	await page.getByLabel("Install address").fill("https://fresh.example.ts.net");
	await page.getByLabel("Token or setup code").fill("wrong");
	await page.getByTestId("onboarding-connect-submit").click();
	await expect(page.getByTestId("onboarding-connect-error")).toContainText("token");
});

test("browser shell switch keeps route, session and composer state", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "preview",
		layout: "compact",
		host: "desktop",
	});
	await openApp(page);
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	const input = page.getByTestId("composer-input");
	await input.fill("draft survives resize");
	await setLayout(page, "wide");
	await expect(page.locator(".app")).toBeVisible();
	await expect(page.getByTestId("composer-input")).toHaveValue("draft survives resize");
	await setLayout(page, "compact");
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	await expect(page.getByTestId("composer-input")).toHaveValue("draft survives resize");
	await page.getByTestId("compact-sessions").click();
	await expect(page.getByTestId("compact-sessions")).toBeVisible();
	await page.getByTestId("new-session").click();
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	await setLayout(page, "wide");
	await expect(page.locator(".app")).toBeVisible();
	await setLayout(page, "compact");
	await expect(page.getByTestId("compact-shell")).toBeVisible();
});

test("wide-touch keeps actions visible, uses touch targets and leaves shortcuts unbound", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "wide",
		capabilities: defaultHostCapabilities("desktop"),
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		workspaceStates: { personal: workspaceState([conversation("c1", "Touch wide")]) },
		entries: { "personal/c1": [textEntry(1, "Wide touch transcript")] },
	});
	await openApp(page);
	await expect(page.locator(".app.touch-actions.touch-targets")).toBeVisible();
	await expect(page.getByTestId("transcript")).toContainText("Wide touch transcript");
	expect(await page.locator(".search .kbd").count()).toBe(0);
	const actions = page.getByTestId("entry-1").locator(".entry-actions");
	await expect
		.poll(async () => await actions.evaluate((element) => getComputedStyle(element).opacity))
		.toBe("1");
	const sendBox = await page.getByTestId("send").boundingBox();
	expect(sendBox?.width ?? 0).toBeGreaterThanOrEqual(36);
	for (const id of ["settings-open", "inspector-toggle", "desktop-session-menu"]) {
		const box = await page.getByTestId(id).boundingBox();
		expect(box?.width ?? 0, id).toBeGreaterThanOrEqual(40);
		expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(40);
	}
	await page.getByTestId("workspace-switcher").click();
	for (const id of ["workspace-new-action", "workspace-manage-action"]) {
		const box = await page.getByTestId(id).boundingBox();
		expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(40);
	}
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette")).toHaveCount(0);
	await page.getByTestId("composer-input").fill("Line one");
	await page.getByTestId("composer-input").press("Enter");
	await expect(page.getByTestId("composer-input")).toHaveValue("Line one\n");
	expect(await callsWith(page, "send_message")).toHaveLength(0);
	await page.getByTestId("send").click();
	await expect.poll(async () => (await callsWith(page, "send_message")).length).toBe(1);
});
