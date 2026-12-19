import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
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

const authenticatedProvider = {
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
};

const effectiveAgent = {
	provider: "anthropic",
	modelId: "sonnet-4.5",
	thinkingLevel: "medium",
	definition: "general",
};

function textEntry(id: number, text: string) {
	return {
		id,
		kind: "acornd.message",
		model: [{ content: text }],
	};
}

function assistantEntry(id: number, text: string) {
	return {
		id,
		kind: "pi.assistant",
		model: [{ content: [{ type: "text", text }] }],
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
	options: {
		providers?: unknown[];
		agent?: unknown;
		defaultModel?: unknown;
		defaultThinking?: string;
		defaultAgent?: string;
	} = {},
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
		providers: options.providers ?? [authenticatedProvider],
		agent: options.agent ?? effectiveAgent,
		defaultModel: options.defaultModel ?? {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
		},
		defaultThinking: options.defaultThinking ?? "medium",
		defaultAgent: options.defaultAgent ?? "general",
		agents: [{ name: "general", layer: "built-in", source: "built-in" }],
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

async function subscribeCount(page: Page, conversation?: string): Promise<number> {
	const calls = await fakeGatewayCalls(page);
	return calls.filter(
		(call) =>
			call.method === "subscribe" &&
			(conversation === undefined ||
				(call.args[0] as { conversation?: string }).conversation === conversation),
	).length;
}

test("creates a session, streams a reply, stops a run and reads real chips", async ({ page }) => {
	const state = workspaceState([]);
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: {},
		sendScripts: {
			"conv-1": [
				{
					delayMs: 60,
					kind: "frame",
					value: {
						entries: [textEntry(1, "Hello")],
						docs: {
							"pi.live": {
								generation: {
									message: {
										content: [{ type: "text", text: "Partial reply" }],
									},
								},
							},
						},
					},
				},
				{
					delayMs: 90,
					kind: "state",
					statePatch: { running: true, title: "Hello session", cost: 0.12 },
				},
				{
					delayMs: 700,
					kind: "frame",
					value: {
						entries: [textEntry(1, "Hello"), assistantEntry(2, "Final reply")],
						docs: {},
					},
				},
				{
					delayMs: 5000,
					kind: "state",
					statePatch: { running: false },
				},
			],
		},
	});
	await page.getByTestId("new-session").click();
	const input = page.getByTestId("composer-input");
	await expect(page.getByTestId("conversation-conv-1")).toBeVisible();
	await expect(input).toBeFocused();
	await expect(page.locator(".conv-head .ct")).toHaveText("New session");
	await expect(page.getByTestId("agent-chip")).toHaveText("general");
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
	await expect(page.getByTestId("effort-chip")).toHaveText("medium");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "subscribe" &&
					(call.args[0] as { conversation?: string }).conversation === "conv-1",
			),
		)
		.toBe(true);

	await input.fill("Hello");
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
	await expect(page.getByTestId("transcript")).toContainText("Hello");
	await expect(page.getByTestId("transcript")).toContainText("Partial reply");
	await expect(page.getByTestId("entry-live")).toBeVisible();
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await expect(page.locator(".conv-head .ct")).toHaveText("Hello session", {
		timeout: 2000,
	});
	await expect(page.getByTestId("conversation-conv-1")).toContainText("$0.12");
	await expect(page.getByTestId("transcript")).toContainText("Final reply", {
		timeout: 3000,
	});
	await expect(page.getByTestId("entry-live")).toHaveCount(0);
	await expect(page.getByTestId("transcript")).not.toContainText("Partial reply");
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await page.getByTestId("composer-stop").click();
	await expect(page.getByTestId("composer-stop")).toHaveCount(0);
	await expect(page.getByTestId("send")).toBeVisible();
	await expect(input).toBeFocused();
	await expect(page.getByTestId("transcript")).toContainText("Final reply");

	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "create_conversation" &&
				(call.args[0] as { workspace?: string }).workspace === "personal",
		),
	).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "send_message" &&
				(call.args[0] as { conversation?: string; text?: string }).conversation ===
					"conv-1" &&
				(call.args[0] as { text?: string }).text === "Hello",
		),
	).toBe(true);
	expect(
		calls.some(
			(call) =>
				call.method === "abort_conversation" &&
				(call.args[0] as { workspace?: string; conversation?: string }).workspace ===
					"personal" &&
				(call.args[0] as { conversation?: string }).conversation === "conv-1",
		),
	).toBe(true);
});

test("selecting an existing conversation calls the route and updates the transcript", async ({
	page,
}) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	const state = workspaceState([first, second]);
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("First transcript");
	await page.getByTestId("conversation-c2").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("Second session");
	await expect(page.getByTestId("transcript")).toContainText("Second transcript");
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "select_conversation" &&
				(call.args[0] as { workspace?: string; conversation?: string }).workspace ===
					"personal" &&
				(call.args[0] as { conversation?: string }).conversation === "c2",
		),
	).toBe(true);
});

test("shows a non-blocking sentence when selecting a conversation fails", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
		conversationErrors: { select: "gateway: could not select conversation" },
	});
	await expect(page.getByTestId("transcript")).toContainText("First transcript");
	await page.getByTestId("conversation-c2").click();
	await expect(page.getByTestId("conversation-error")).toContainText(
		"gateway: could not select conversation",
	);
	await expect(page.locator(".conv-head .ct")).toHaveText("Second session");
	await expect(page.getByTestId("transcript")).toContainText("Second transcript");
	await page.getByTestId("conversation-error").getByRole("button", { name: "Dismiss" }).click();
	await expect(page.getByTestId("conversation-error")).toHaveCount(0);
});

test("keeps the composer text and shows the gateway sentence when send fails", async ({ page }) => {
	const state = workspaceState([conversation("c1", "Existing session")]);
	const sentence = "gateway: send rejected: conversation busy";
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: { "personal/c1": [textEntry(1, "Existing transcript")] },
		sendErrors: { c1: sentence },
	});
	await expect(page.getByTestId("transcript")).toContainText("Existing transcript");
	const input = page.getByTestId("composer-input");
	await input.fill("Will fail");
	await page.getByTestId("send").click();
	await expect(page.getByTestId("conversation-error")).toContainText(sentence);
	await expect(input).toHaveValue("Will fail");
	await expect(page.getByTestId("send")).toBeVisible();
	await expect(page.getByTestId("transcript")).not.toContainText("Will fail");
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "send_message" &&
				(call.args[0] as { text?: string }).text === "Will fail",
		),
	).toBe(true);
});

test("blocks the composer without a provider, opens Settings and unblocks on state update", async ({
	page,
}) => {
	const unauthenticated = {
		...authenticatedProvider,
		authenticated: false,
		authType: undefined,
	};
	const blockedState = workspaceState([conversation("c1", "Blocked session")], {
		providers: [unauthenticated],
	});
	const unblockedState = workspaceState([conversation("c1", "Blocked session")]);
	await openRealConsole(page, {
		workspaceStates: { personal: blockedState },
		entries: { "personal/c1": [textEntry(1, "Blocked transcript")] },
		streamEvents: {
			"personal/c1": [{ delayMs: 800, kind: "state", data: unblockedState }],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("Blocked transcript");
	const blocked = page.getByTestId("composer-blocked");
	await expect(blocked).toContainText("No provider connected");
	await expect(page.getByTestId("composer-input")).toBeDisabled();
	await expect(page.getByTestId("send")).toBeDisabled();
	const popupPromise = page.waitForEvent("popup");
	await blocked.getByRole("button", { name: "Connect a provider" }).click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByTestId("settings")).toBeVisible();
	await popup.close();
	await expect(page.getByTestId("composer-blocked")).toHaveCount(0, { timeout: 3000 });
	await expect(page.getByTestId("composer-input")).toBeEnabled();
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
});

test("blocks the composer when an authenticated provider has no allowed models", async ({
	page,
}) => {
	const noModels = {
		...authenticatedProvider,
		models: [],
	};
	const state = workspaceState([conversation("c1", "No models session")], {
		providers: [noModels],
	});
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: { "personal/c1": [textEntry(1, "Still visible transcript")] },
	});
	await expect(page.getByTestId("transcript")).toContainText("Still visible transcript");
	await expect(page.getByTestId("composer-blocked")).toContainText("No model allowed");
	await expect(
		page.getByTestId("composer-blocked").getByRole("button", { name: "Choose models" }),
	).toBeVisible();
	await expect(page.getByTestId("composer-input")).toBeDisabled();
	await expect(page.getByTestId("send")).toBeDisabled();
});

test("auto-reconnects after a stream error and renders the recovered frames", async ({ page }) => {
	const state = workspaceState([conversation("c1", "Reconnect session")]);
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: { "personal/c1": [textEntry(1, "Initial answer")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 20,
					kind: "error",
					data: "gateway stream failed: connection reset",
					once: true,
				},
				{ delayMs: 1, kind: "closed", data: null, once: true },
				{
					delayMs: 10,
					kind: "frame",
					minSubscription: 2,
					data: {
						type: "view",
						conversationId: "c1",
						seq: 9,
						pages: true,
						value: {
							entries: [
								textEntry(1, "Initial answer"),
								textEntry(2, "After reconnect"),
							],
							docs: {},
						},
					},
				},
			],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("Initial answer");
	const strip = page.getByTestId("stream-state");
	await expect(strip).toContainText("gateway stream failed: connection reset");
	await expect(strip).toContainText("Reconnecting…");
	expect(await subscribeCount(page, "c1")).toBe(1);
	await expect.poll(() => subscribeCount(page, "c1"), { timeout: 3500 }).toBe(2);
	await expect(strip).toHaveCount(0);
	await expect(page.getByTestId("transcript")).toContainText("After reconnect", {
		timeout: 2000,
	});
});

test("manual Retry reconnects immediately and clears the stream error", async ({ page }) => {
	const state = workspaceState([conversation("c1", "Manual reconnect session")]);
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: { "personal/c1": [textEntry(1, "Initial answer")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 20,
					kind: "error",
					data: "gateway stream failed: reset",
					once: true,
				},
				{ delayMs: 1, kind: "closed", data: null, once: true },
				{
					delayMs: 10,
					kind: "frame",
					minSubscription: 2,
					data: {
						type: "view",
						conversationId: "c1",
						seq: 10,
						pages: true,
						value: {
							entries: [
								textEntry(1, "Initial answer"),
								textEntry(2, "Manual reconnect frame"),
							],
							docs: {},
						},
					},
				},
			],
		},
	});
	await expect(page.getByTestId("transcript")).toContainText("Initial answer");
	const strip = page.getByTestId("stream-state");
	await expect(strip).toContainText("gateway stream failed: reset");
	await strip.getByRole("button", { name: "Retry" }).click();
	await expect.poll(() => subscribeCount(page, "c1"), { timeout: 700 }).toBe(2);
	await expect(strip).toHaveCount(0);
	await expect(page.getByTestId("transcript")).toContainText("Manual reconnect frame");
});

test("auto-follows streamed entries near the bottom and preserves scroll when reading older", async ({
	page,
}) => {
	const entries = Array.from({ length: 30 }, (_, index) =>
		textEntry(index + 1, `Entry ${index + 1}`),
	);
	const state = workspaceState([conversation("c1", "Scroll session")]);
	await openRealConsole(page, {
		workspaceStates: { personal: state },
		entries: { "personal/c1": entries },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 250,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						seq: 20,
						pages: true,
						value: { entries: [textEntry(31, "Entry 31")], docs: {} },
					},
				},
				{
					delayMs: 750,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						seq: 21,
						pages: true,
						value: { entries: [textEntry(32, "Entry 32")], docs: {} },
					},
				},
			],
		},
	});
	const transcript = page.getByTestId("transcript");
	await expect(transcript).toContainText("Entry 30");
	const nearBottom = async () =>
		transcript.evaluate((element) => ({
			distance: element.scrollHeight - element.scrollTop - element.clientHeight,
			scrollHeight: element.scrollHeight,
			clientHeight: element.clientHeight,
		}));
	await expect.poll(async () => (await nearBottom()).distance).toBeLessThanOrEqual(20);
	expect((await nearBottom()).scrollHeight).toBeGreaterThan((await nearBottom()).clientHeight);
	await expect(transcript).toContainText("Entry 31");
	await expect.poll(async () => (await nearBottom()).distance).toBeLessThanOrEqual(20);

	await transcript.evaluate((element) => {
		element.scrollTop = 0;
		element.dispatchEvent(new Event("scroll"));
	});
	await expect(transcript).toContainText("Entry 32");
	expect(await transcript.evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(1);
});
