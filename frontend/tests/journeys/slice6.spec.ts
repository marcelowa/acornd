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
			{
				id: "haiku-4.5",
				name: "haiku-4.5",
				contextWindow: 200000,
				thinkingLevels: ["off", "low", "medium"],
			},
			{
				id: "opus-4.5",
				name: "opus-4.5",
				contextWindow: 200000,
				thinkingLevels: ["off", "low", "medium", "high"],
			},
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		authenticated: true,
		authType: "api_key",
		authTypes: ["api_key"],
		models: [
			{
				id: "gpt-5.2",
				name: "gpt-5.2",
				contextWindow: 400000,
				thinkingLevels: ["low", "medium", "high"],
			},
		],
	},
	{
		id: "unused",
		name: "Unused",
		authenticated: false,
		authTypes: [],
		models: [{ id: "hidden-model", name: "hidden-model" }],
	},
];

function textEntry(id: number, text: string) {
	return {
		id,
		kind: "acornd.message",
		model: [{ content: text }],
	};
}

function assistantEntry(id: number, text: string, error?: string) {
	return {
		id,
		kind: "pi.assistant",
		model: [
			{
				content: [{ type: "text", text }],
				...(error === undefined ? {} : { stopReason: "error", errorMessage: error }),
			},
		],
	};
}

function toolEntry(id: number, output: string) {
	return {
		id,
		kind: "pi.tool-result",
		model: [{ content: output, toolName: "go test", toolCallId: "call-1" }],
	};
}

function noticeEntry(id: number, text: string) {
	return { id, kind: "acornd.notice", data: { text } };
}

function conversation(
	id: string,
	title: string,
	options: { hidden?: boolean; running?: boolean } = {},
) {
	return {
		id,
		title,
		root: true,
		hidden: options.hidden ?? false,
		running: options.running ?? false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
}

function workspaceState(
	conversations: ReturnType<typeof conversation>[],
	options: {
		agent?: unknown;
		defaultModel?: unknown;
		defaultThinking?: string;
		defaultAgent?: string;
		inherited?: { model: boolean; thinking: boolean; agent: boolean };
		draft?: unknown;
		agents?: unknown[];
		subagent?: boolean;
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
	const active = conversations[0];
	return {
		workspace,
		workspaces: [workspace],
		conversations,
		...(active === undefined ? {} : { conversation: active }),
		providers,
		agent: options.agent ?? {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
			definition: "general",
		},
		defaultModel: options.defaultModel ?? {
			provider: "anthropic",
			modelId: "sonnet-4.5",
		},
		defaultThinking: options.defaultThinking ?? "medium",
		defaultAgent: options.defaultAgent ?? "general",
		inherited: options.inherited ?? { model: true, thinking: true, agent: true },
		...(options.draft === undefined ? {} : { draft: options.draft }),
		agents: options.agents ?? [
			{ name: "general", description: "default", source: "built-in", layer: "global" },
			{ name: "reviewer", description: "diff review", source: "built-in", layer: "global" },
		],
		subagent: options.subagent ?? false,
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

async function openSessionMenu(page: Page, conversationId: string) {
	const row = page.getByTestId(`conversation-${conversationId}`);
	await row.hover();
	await page.getByTestId(`session-menu-${conversationId}`).click();
	await expect(page.getByTestId("session-menu")).toBeVisible();
}

test("renames a session in place, cancels and rejects an empty title", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
	});
	await expect(page.locator(".conv-head .ct")).toHaveText("First session");

	await openSessionMenu(page, "c1");
	await expect(page.getByTestId("session-menu")).toContainText("Rename");
	await expect(page.getByTestId("session-menu")).toContainText("Compact…");
	await expect(page.getByTestId("session-menu")).toContainText("Hide");
	await expect(page.getByTestId("session-menu")).not.toContainText("Stop run");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Rename" }).click();
	const input = page.getByTestId("rename-input");
	await expect(input).toBeVisible();
	await input.fill("Renamed session");
	await input.press("Enter");
	await expect(page.getByTestId("conversation-c1")).toContainText("Renamed session");
	await expect(page.locator(".conv-head .ct")).toHaveText("Renamed session");
	let calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "rename_conversation" &&
				(call.args[0] as { workspace?: string; conversation?: string; title?: string })
					.workspace === "personal" &&
				(call.args[0] as { conversation?: string }).conversation === "c1" &&
				(call.args[0] as { title?: string }).title === "Renamed session",
		),
	).toBe(true);

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Rename" }).click();
	const cancelInput = page.getByTestId("rename-input");
	await cancelInput.fill("Never used");
	await cancelInput.press("Escape");
	await expect(page.getByTestId("rename-input")).toHaveCount(0);
	await expect(page.getByTestId("conversation-c1")).toContainText("Renamed session");

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Rename" }).click();
	const emptyInput = page.getByTestId("rename-input");
	await emptyInput.fill("   ");
	await emptyInput.press("Enter");
	await expect(page.getByTestId("conversation-error")).toContainText("title is required");
	await expect(page.getByTestId("conversation-c1")).toContainText("Renamed session");
	calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "rename_conversation")).toHaveLength(1);
});

test("hides, filters and restores hidden sessions and stops a running row", async ({ page }) => {
	const first = conversation("c1", "First session", { running: true });
	const second = conversation("c2", "Second session");
	const hidden = conversation("c3", "Old hidden", { hidden: true });
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second, hidden]) },
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	await expect(page.getByTestId("hidden-filter")).toContainText("Hidden 1");

	await openSessionMenu(page, "c1");
	await expect(page.getByTestId("session-menu")).toContainText("Stop run");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Stop run" }).click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "abort_conversation" &&
					(call.args[0] as { conversation?: string }).conversation === "c1",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("conversation-c1")).toBeVisible();

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Hide" }).click();
	await expect(page.locator(".conv-head .ct")).toHaveText("Second session");
	await expect(page.getByTestId("conversation-c1")).toHaveCount(0);
	await expect(page.getByTestId("hidden-filter")).toContainText("Hidden 2");
	const hideCalls = (await fakeGatewayCalls(page)).filter(
		(call) => call.method === "hide_conversation",
	);
	expect(hideCalls).toHaveLength(1);
	expect(hideCalls[0]?.args[0]).toMatchObject({
		workspace: "personal",
		conversation: "c1",
		hidden: true,
	});

	await page.getByTestId("hidden-filter").click();
	await expect(page.getByTestId("hidden-filter")).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("hidden-filter")).toHaveClass(/\bon\b/);
	await expect(page.getByTestId("hidden-c1")).toContainText("First session");
	await expect(page.getByTestId("hidden-c3")).toContainText("Old hidden");
	await expect(page.getByTestId("conversation-c2")).toHaveCount(0);
	await page.getByTestId("restore-c3").click();
	await expect(page.getByTestId("hidden-c3")).toHaveCount(0);
	await expect(page.getByTestId("hidden-filter")).toContainText("Hidden 1");
	const restoreCalls = (await fakeGatewayCalls(page)).filter(
		(call) => call.method === "hide_conversation",
	);
	expect(restoreCalls[1]?.args[0]).toMatchObject({
		workspace: "personal",
		conversation: "c3",
		hidden: false,
	});

	await page.getByTestId("hidden-filter").click();
	await expect(page.getByTestId("hidden-filter")).toHaveAttribute("aria-pressed", "false");
	await expect(page.getByTestId("conversation-c2")).toBeVisible();
	await expect(page.getByTestId("conversation-c3")).toBeVisible();
});

test("compacts a session through preview, cancel, confirm and inline errors", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [
				textEntry(1, "One"),
				assistantEntry(2, "Two"),
				textEntry(3, "Three"),
				assistantEntry(4, "Four"),
			],
		},
	});
	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Compact…" }).click();
	const dialog = page.getByTestId("compact-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole("heading", { name: "Compact session" })).toBeVisible();
	await expect(dialog).toContainText("entries");
	await expect(dialog).toContainText("turns");
	await expect(dialog.locator(".facts .n").first()).toHaveText("4");
	await expect(dialog.locator(".facts .n").nth(1)).toHaveText("2");
	expect(
		(await fakeGatewayCalls(page)).some(
			(call) =>
				call.method === "compact_preview" &&
				(call.args[0] as { conversation?: string }).conversation === "c1",
		),
	).toBe(true);

	await dialog.getByTestId("compact-cancel").click();
	await expect(dialog).toHaveCount(0);
	expect(
		(await fakeGatewayCalls(page)).some((call) => call.method === "compact_conversation"),
	).toBe(false);

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Compact…" }).click();
	await expect(page.getByTestId("compact-dialog")).toBeVisible();
	await page.getByTestId("compact-confirm").click();
	await expect(page.getByTestId("compact-dialog")).toHaveCount(0);
	expect(
		(await fakeGatewayCalls(page)).some(
			(call) =>
				call.method === "compact_conversation" &&
				(call.args[0] as { conversation?: string }).conversation === "c1",
		),
	).toBe(true);
});

test("shows compact preview and apply errors inline", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "One")] },
		conversationErrors: { compactPreview: "gateway: preview refused" },
	});
	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Compact…" }).click();
	await expect(page.getByTestId("compact-error")).toHaveText("gateway: preview refused");
	await expect(page.getByTestId("compact-confirm")).toBeDisabled();
	await page.getByTestId("compact-cancel").click();
	await expect(page.getByTestId("compact-dialog")).toHaveCount(0);
});

test("shows compact apply errors inline", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "One")] },
		conversationErrors: { compact: "gateway: compact refused" },
	});
	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Compact…" }).click();
	const dialog = page.getByTestId("compact-dialog");
	await expect(dialog.locator(".facts .n").first()).toHaveText("1");
	await page.getByTestId("compact-confirm").click();
	await expect(page.getByTestId("compact-error")).toHaveText("gateway: compact refused");
	await expect(dialog).toBeVisible();
});

test("forks from a message, selects the fork and resets the stream", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "Fork start"), assistantEntry(2, "Later answer")],
			"personal/c2": [textEntry(3, "Other session")],
		},
	});
	const entry = page.getByTestId("entry-1");
	await entry.hover();
	await entry.getByRole("button", { name: "Fork" }).click();
	await expect(page.locator(".conv-head .ct")).toHaveText("Fork of First session");
	await expect(page.getByTestId("transcript")).toContainText("Fork start");
	await expect(page.getByTestId("transcript")).not.toContainText("Later answer");
	const calls = await fakeGatewayCalls(page);
	const forkCall = calls.find((call) => call.method === "fork_conversation");
	expect(forkCall?.args[0]).toMatchObject({
		workspace: "personal",
		conversation: "c1",
		at: "1",
	});
	const subscribedFork = calls.filter(
		(call) =>
			call.method === "subscribe" &&
			(call.args[0] as { conversation?: string }).conversation !== "c1" &&
			(call.args[0] as { conversation?: string }).conversation !== "c2",
	);
	expect(subscribedFork.length).toBeGreaterThan(0);
});

test("copies user, assistant, tool and notice text to the clipboard", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				textEntry(1, "User words"),
				assistantEntry(2, "Assistant words", "provider failed"),
				toolEntry(3, "tool output line"),
				noticeEntry(4, "context reset"),
			],
		},
	});
	await page.evaluate(() => {
		const copied: string[] = [];
		(window as unknown as { __copied?: string[] }).__copied = copied;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copied.push(text);
				},
			},
		});
	});
	const copied = async () =>
		await page.evaluate(() => (window as unknown as { __copied?: string[] }).__copied ?? []);
	const entry1 = page.getByTestId("entry-1");
	await entry1.hover();
	await entry1.getByRole("button", { name: "Copy" }).click();
	const entry2 = page.getByTestId("entry-2");
	await entry2.hover();
	await entry2.getByRole("button", { name: "Copy" }).first().click();
	await entry2.getByRole("button", { name: "Copy" }).last().click();
	await page.getByRole("button", { name: "Copy tool output" }).click();
	const notice = page.getByTestId("entry-4");
	await notice.hover();
	await notice.getByRole("button", { name: "Copy" }).click();
	await expect
		.poll(copied)
		.toEqual([
			"User words",
			"provider failed",
			"Assistant words",
			"tool output line",
			"context reset",
		]);
});

test("pins model, effort and agent, clears pins and resets to defaults", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
	});
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
	await expect(page.getByTestId("effort-chip")).toHaveText("medium");
	await expect(page.getByTestId("agent-chip")).toHaveText("general");

	await page.getByTestId("model-chip").click();
	const modelPopover = page.getByTestId("model-popover");
	await expect(modelPopover).toContainText("inherits install");
	await expect(page.getByTestId("model-option-hidden-model")).toHaveCount(0);
	await page.getByTestId("model-filter").fill("zzz");
	await expect(modelPopover).toContainText("No matches");
	await page.getByTestId("model-filter").fill("haiku");
	await page.getByTestId("model-option-haiku-4.5").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find(
					(call) => call.method === "set_conversation_agent",
				)?.args[0],
		)
		.toEqual({
			workspace: "personal",
			conversation: "c1",
			provider: "anthropic",
			modelId: "haiku-4.5",
			thinkingLevel: null,
			definition: null,
		});
	await expect(page.getByTestId("model-chip")).toHaveText("haiku-4.5");
	await expect(modelPopover).toContainText("pinned");

	await expect(page.getByTestId("effort-high")).toHaveCount(0);
	await page.getByTestId("effort-low").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "set_conversation_agent")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			provider: null,
			modelId: null,
			thinkingLevel: "low",
			definition: null,
		});
	await expect(page.getByTestId("effort-chip")).toHaveText("low");

	await page.getByTestId("effort-default").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "set_conversation_agent")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			provider: null,
			modelId: null,
			thinkingLevel: "",
			definition: null,
		});
	await expect(page.getByTestId("effort-chip")).toHaveText("medium");

	await page.getByTestId("model-default").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "set_conversation_agent")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			provider: "",
			modelId: "",
			thinkingLevel: null,
			definition: null,
		});
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
	await expect(modelPopover).toContainText("inherits install");

	await page.getByTestId("agent-chip").click();
	const agentPopover = page.getByTestId("agent-popover");
	await expect(agentPopover).toContainText("reviewer");
	await page.getByTestId("agent-option-reviewer").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "set_conversation_agent")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			provider: null,
			modelId: null,
			thinkingLevel: null,
			definition: "reviewer",
		});
	await expect(page.getByTestId("agent-chip")).toHaveText("reviewer");
	await page.getByTestId("agent-default").click();
	await expect(page.getByTestId("agent-chip")).toHaveText("general");

	await page.getByTestId("model-chip").click();
	await page.getByTestId("model-option-opus-4.5").click();
	await expect(page.getByTestId("model-chip")).toHaveText("opus-4.5");
	await page.getByTestId("effort-high").click();
	await expect(page.getByTestId("effort-chip")).toHaveText("high");
	await page.getByTestId("reset-defaults").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "set_conversation_agent")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			provider: "",
			modelId: "",
			thinkingLevel: "",
			definition: "",
		});
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
	await expect(page.getByTestId("effort-chip")).toHaveText("medium");
	await expect(page.getByTestId("model-popover")).toContainText("inherits install");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("model-popover")).toHaveCount(0);
});

test("restores drafts, debounces saves, flushes on switch and sends or fails", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	const stamp = Date.UTC(2026, 0, 2, 14, 2);
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first, second], {
				draft: { text: "Saved draft", attachments: [], updatedAt: stamp },
			}),
		},
		entries: {
			"personal/c1": [textEntry(1, "First transcript")],
			"personal/c2": [textEntry(2, "Second transcript")],
		},
	});
	const input = page.getByTestId("composer-input");
	await expect(input).toHaveValue("Saved draft");
	await expect(page.getByTestId("draft-stamp")).toContainText("draft ·");
	await page.waitForTimeout(850);
	expect((await fakeGatewayCalls(page)).some((call) => call.method === "save_draft")).toBe(false);

	await input.fill("Saved draft more");
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "save_draft")
					?.args[0],
			{ timeout: 2000 },
		)
		.toEqual({
			workspace: "personal",
			conversation: "c1",
			text: "Saved draft more",
			attachments: [],
		});

	await input.fill("Flush on switch");
	await page.getByTestId("conversation-c2").click();
	await expect(input).toHaveValue("");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page))
				.filter((call) => call.method === "save_draft")
				.map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			text: "Flush on switch",
			attachments: [],
		});

	await page.getByTestId("conversation-c1").click();
	await expect(input).toHaveValue("Flush on switch");
	await input.fill("Send this");
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
	await expect(page.getByTestId("draft-stamp")).toHaveCount(0);
	await page.waitForTimeout(850);
	const afterSend = (await fakeGatewayCalls(page)).filter(
		(call) =>
			call.method === "save_draft" &&
			(call.args[0] as { text?: string }).text === "" &&
			(call.args[0] as { conversation?: string }).conversation === "c1",
	);
	expect(afterSend).toHaveLength(0);
});

test("clears a saved draft when the composer is emptied", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				draft: { text: "Will clear", attachments: [], updatedAt: Date.now() },
			}),
		},
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
	});
	const input = page.getByTestId("composer-input");
	await expect(input).toHaveValue("Will clear");
	await expect(page.getByTestId("draft-stamp")).toBeVisible();
	await input.fill("");
	await expect(page.getByTestId("draft-stamp")).toHaveCount(0);
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "save_draft")
					?.args[0],
			{ timeout: 2000 },
		)
		.toEqual({
			workspace: "personal",
			conversation: "c1",
			text: "",
			attachments: [],
		});
});

test("disables pickers for a subagent session", async ({ page }) => {
	const first = conversation("c1", "Subagent session");
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				subagent: true,
				inherited: { model: false, thinking: false, agent: false },
				draft: undefined,
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Subagent transcript")] },
	});
	await expect(page.getByTestId("model-chip")).toBeDisabled();
	await expect(page.getByTestId("effort-chip")).toBeDisabled();
	await expect(page.getByTestId("agent-chip")).toBeDisabled();
	await expect(page.locator(".composer-note")).toContainText("set by its creator");
});

test("keeps text on draft save errors and send failures", async ({ page }) => {
	const first = conversation("c1", "First session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "First transcript")] },
		sendErrors: { c1: "gateway: send refused" },
		conversationErrors: { draft: "gateway: draft refused" },
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Keep this");
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: draft refused", {
		timeout: 2000,
	});
	await expect(input).toHaveValue("Keep this");
	await page.getByTestId("send").click();
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: send refused");
	await expect(input).toHaveValue("Keep this");
});

test("shows gateway sentences for rename, hide, fork and pin errors", async ({ page }) => {
	const first = conversation("c1", "First session");
	const second = conversation("c2", "Second session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, second]) },
		entries: {
			"personal/c1": [textEntry(1, "Fork start"), assistantEntry(2, "Answer")],
		},
		conversationErrors: {
			rename: "gateway: rename refused",
			hide: "gateway: hide refused",
			fork: "gateway: fork refused",
			agent: "gateway: agent refused",
		},
	});

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Rename" }).click();
	const renameInput = page.getByTestId("rename-input");
	await renameInput.fill("Will fail");
	await renameInput.press("Enter");
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: rename refused");
	await expect(page.getByTestId("conversation-c1")).toContainText("First session");

	await openSessionMenu(page, "c1");
	await page.getByTestId("session-menu").getByRole("menuitem", { name: "Hide" }).click();
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: hide refused");
	await expect(page.getByTestId("conversation-c1")).toBeVisible();

	const entry = page.getByTestId("entry-1");
	await entry.hover();
	await entry.getByRole("button", { name: "Fork" }).click();
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: fork refused");
	await expect(page.locator(".conv-head .ct")).toHaveText("First session");

	await page.getByTestId("model-chip").click();
	await page.getByTestId("model-option-opus-4.5").click();
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: agent refused");
	await expect(page.getByTestId("model-chip")).toHaveText("sonnet-4.5");
});
