import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import {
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

const provider = {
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

function conversation(id: string, title: string) {
	return {
		id,
		title,
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
}

function workspaceState(conversations: ReturnType<typeof conversation>[]) {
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
		providers: [provider],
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

function assistantEntry(id: number, text: string) {
	return {
		id,
		kind: "pi.assistant",
		model: [{ content: [{ type: "text", text }] }],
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

test("renders RTL transcript text naturally and keeps code and tools LTR", async ({ page }) => {
	const first = conversation("c1", "RTL session");
	const entries = [
		textEntry(1, "مرحبا بالعالم"),
		{
			id: 2,
			kind: "pi.assistant",
			model: [
				{
					content: [
						{ type: "thinking", thinking: "أفكر في الحل" },
						{ type: "text", text: "استخدم `git status` الآن" },
					],
				},
			],
		},
		{ id: 3, kind: "acornd.notice", data: { text: "تم إيقاف التشغيل" } },
		{
			id: 4,
			kind: "pi.tool-result",
			model: [{ content: "خطأ في الأمر", toolName: "go test", toolCallId: "call-1" }],
		},
		{
			id: 5,
			kind: "pi.assistant",
			model: [{ content: [], stopReason: "error", errorMessage: "فشل الطلب" }],
		},
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": entries },
	});
	const transcript = page.getByTestId("transcript");
	await expect(transcript).toContainText("مرحبا بالعالم");

	const user = page.getByTestId("entry-1").locator(".msg-user");
	await expect(user).toHaveAttribute("dir", "auto");
	expect(await user.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");

	const prose = page.getByTestId("entry-2").locator(".prose");
	await expect(prose).toHaveAttribute("dir", "auto");
	expect(await prose.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");
	expect(
		await prose
			.locator("p")
			.first()
			.evaluate((element) => getComputedStyle(element).direction),
	).toBe("rtl");
	const code = prose.locator("code");
	await expect(code).toHaveAttribute("dir", "ltr");
	expect(await code.evaluate((element) => getComputedStyle(element).direction)).toBe("ltr");
	expect(await code.evaluate((element) => getComputedStyle(element).unicodeBidi)).toBe("isolate");

	await page.getByTestId("entry-2").getByTestId("thinking-toggle").click();
	const think = page.getByTestId("entry-2").locator(".think");
	await expect(think).toHaveAttribute("dir", "auto");
	const thinkText = page.getByTestId("entry-2").locator(".think-text");
	await expect(thinkText).toHaveAttribute("dir", "auto");
	expect(await thinkText.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");

	const notice = page.getByTestId("entry-3").locator(".notice");
	await expect(notice).toHaveAttribute("dir", "auto");
	expect(await notice.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");

	const tool = transcript.locator(".tool").first();
	await expect(tool).toHaveAttribute("dir", "ltr");
	expect(await tool.evaluate((element) => getComputedStyle(element).direction)).toBe("ltr");
	const toolHead = tool.locator(".tool-head");
	await expect(toolHead).toHaveAttribute("dir", "ltr");
	expect(await toolHead.evaluate((element) => getComputedStyle(element).direction)).toBe("ltr");
	const toolBody = tool.locator(".tool-body");
	await expect(toolBody).toHaveAttribute("dir", "ltr");
	expect(await toolBody.evaluate((element) => getComputedStyle(element).direction)).toBe("ltr");

	const errorText = page.getByTestId("entry-5").locator(".errbox-text");
	await expect(errorText).toHaveAttribute("dir", "auto");
	expect(await errorText.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");

	const input = page.getByTestId("composer-input");
	await expect(input).toHaveAttribute("dir", "auto");
	await input.fill("مرحبا");
	expect(await input.evaluate((element) => getComputedStyle(element).direction)).toBe("rtl");
});

test("shows an optimistic user message and immediate feedback through delayed send and stream", async ({
	page,
}) => {
	const first = conversation("c1", "Slow session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		gates: [
			"send_message:personal/c1",
			"conversation_event:personal/c1:0",
			"conversation_event:personal/c1:1",
			"conversation_event:personal/c1:2",
		],
		sendScripts: {
			c1: [
				{
					delayMs: 0,
					kind: "frame",
					value: {
						entries: [textEntry(1, "Existing"), textEntry(2, "Hello")],
						docs: {},
					},
				},
				{
					delayMs: 0,
					kind: "frame",
					value: {
						entries: [
							textEntry(1, "Existing"),
							textEntry(2, "Hello"),
							assistantEntry(3, "Reply"),
						],
						docs: {},
					},
				},
				{ delayMs: 0, kind: "state", statePatch: { running: false } },
			],
		},
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Hello");
	await input.press("Enter");

	await expect(input).toHaveValue("");
	const pending = page.getByTestId("entry-pending-1");
	await expect(pending).toBeVisible();
	await expect(pending).toContainText("Hello");
	await expect(pending.locator(".msg-user")).toHaveAttribute("data-pending", "sending");
	await expect(pending.getByRole("button")).toHaveCount(0);
	await expect(page.getByTestId("composer-status")).toHaveText("Sending…");
	await expect(page.getByTestId("composer-stop")).toBeVisible();

	await releaseFakeGate(page, "send_message:personal/c1");
	await expect(pending.locator(".msg-user")).toHaveAttribute("data-pending", "queued");
	await expect(page.getByTestId("composer-status")).toHaveText("Working…");
	await expect(page.getByTestId("run-working")).toBeVisible();
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await expect(page.getByTestId("conversation-c1").locator(".dot.run")).toBeVisible();

	await releaseFakeGate(page, "conversation_event:personal/c1:0");
	await expect(page.getByTestId("entry-pending-1")).toHaveCount(0);
	await expect(
		page.getByTestId("transcript").locator(".msg-user").filter({ hasText: "Hello" }),
	).toHaveCount(1);
	await expect(page.getByTestId("run-working")).toBeVisible();

	await releaseFakeGate(page, "conversation_event:personal/c1:1");
	await expect(page.getByTestId("transcript")).toContainText("Reply");

	await releaseFakeGate(page, "conversation_event:personal/c1:2");
	await expect(page.getByTestId("run-working")).toHaveCount(0);
	await expect(page.getByTestId("composer-stop")).toHaveCount(0);
	await expect(page.getByTestId("composer-status")).toHaveCount(0);
	await expect(page.getByTestId("conversation-c1").locator(".dot.idle")).toBeVisible();
});

test("removes the optimistic entry and restores text when send fails", async ({ page }) => {
	const first = conversation("c1", "Failing session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		gates: ["send_message:personal/c1"],
		sendErrors: { c1: "gateway: send refused" },
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Will fail");
	await input.press("Enter");
	await expect(input).toHaveValue("");
	await expect(page.getByTestId("entry-pending-1")).toBeVisible();
	await expect(page.getByTestId("composer-status")).toHaveText("Sending…");
	await expect(page.getByTestId("composer-stop")).toBeVisible();

	await releaseFakeGate(page, "send_message:personal/c1");
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: send refused");
	await expect(page.getByTestId("entry-pending-1")).toHaveCount(0);
	await expect(input).toHaveValue("Will fail");
	await expect(page.getByTestId("composer-status")).toHaveCount(0);
	await expect(page.getByTestId("composer-stop")).toHaveCount(0);
	await expect(page.getByTestId("transcript")).not.toContainText("Will fail");
});

test("abort clears the optimistic entry, stop and working state", async ({ page }) => {
	const first = conversation("c1", "Abort session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		sendScripts: {
			c1: [
				{
					delayMs: 5000,
					kind: "frame",
					value: {
						entries: [textEntry(1, "Existing"), textEntry(2, "Cancel me")],
						docs: {},
					},
				},
			],
		},
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Cancel me");
	await input.press("Enter");
	await expect(page.getByTestId("entry-pending-1").locator(".msg-user")).toHaveAttribute(
		"data-pending",
		"queued",
		{ timeout: 2000 },
	);
	await expect(page.getByTestId("run-working")).toBeVisible();
	await page.getByTestId("composer-stop").click();
	await expect(page.getByTestId("entry-pending-1")).toHaveCount(0);
	await expect(page.getByTestId("composer-stop")).toHaveCount(0);
	await expect(page.getByTestId("run-working")).toHaveCount(0, { timeout: 2000 });
	await expect(page.getByTestId("composer-status")).toHaveCount(0);
	await expect(page.getByTestId("conversation-c1").locator(".dot.idle")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	expect(
		calls.some(
			(call) =>
				call.method === "abort_conversation" &&
				(call.args[0] as { conversation?: string }).conversation === "c1",
		),
	).toBe(true);
});
