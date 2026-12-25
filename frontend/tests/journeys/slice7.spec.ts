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
		{
			id: "opus-4.5",
			name: "opus-4.5",
			contextWindow: 200000,
			thinkingLevels: ["off", "low", "medium", "high"],
		},
	],
};

const TINY_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==";

function conversation(
	id: string,
	title: string,
	options: {
		running?: boolean;
		hidden?: boolean;
		tokens?: number;
		cost?: number;
		children?: string[];
		runsOk?: number;
		runsFailed?: number;
		filesTouched?: number;
	} = {},
) {
	return {
		id,
		title,
		root: true,
		hidden: options.hidden ?? false,
		running: options.running ?? false,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: options.tokens ?? 0,
		cost: options.cost ?? 0,
		...(options.children === undefined ? {} : { children: options.children }),
		...(options.runsOk === undefined ? {} : { runsOk: options.runsOk }),
		...(options.runsFailed === undefined ? {} : { runsFailed: options.runsFailed }),
		...(options.filesTouched === undefined ? {} : { filesTouched: options.filesTouched }),
	};
}

function workspaceState(
	conversations: ReturnType<typeof conversation>[],
	options: {
		capabilities?: unknown;
		sandbox?: unknown;
		workerUp?: boolean;
		workerError?: string;
		workerPid?: number;
		run?: unknown;
		draft?: unknown;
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
		providers: [provider],
		capabilities: options.capabilities ?? { steer: true, subagents: true, sandbox: "bwrap" },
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
		...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
		...(options.workerUp === undefined ? {} : { workerUp: options.workerUp }),
		...(options.workerError === undefined ? {} : { workerError: options.workerError }),
		...(options.workerPid === undefined ? {} : { workerPid: options.workerPid }),
		...(options.run === undefined ? {} : { run: options.run }),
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

function assistantEntry(id: number, text: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		kind: "pi.assistant",
		model: [{ content: [{ type: "text", text }], ...extra }],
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

function sendCalls(calls: Awaited<ReturnType<typeof fakeGatewayCalls>>) {
	return calls
		.filter((call) => call.method === "send_message")
		.map((call) => call.args[0] as Record<string, unknown>);
}

test("running composer shows Stop, Queue and Steer and merges optimistic rows with inbox", async ({
	page,
}) => {
	const first = conversation("c1", "Running session", { running: true });
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		sendScripts: {
			c1: [
				{
					delayMs: 200,
					kind: "frame",
					value: {
						entries: [textEntry(1, "Existing")],
						docs: {
							"pi.inbox": {
								items: [
									{
										id: "u1",
										mode: "steer",
										content: "Steer this",
									},
								],
							},
						},
					},
				},
			],
		},
	});
	const input = page.getByTestId("composer-input");
	await expect(page.getByTestId("composer-stop")).toBeVisible();
	await expect(page.getByTestId("queue-send")).toBeDisabled();
	await expect(page.getByTestId("steer-send")).toBeDisabled();

	await input.fill("Steer this");
	await expect(page.getByTestId("queue-send")).toBeEnabled();
	await expect(page.getByTestId("steer-send")).toBeEnabled();
	await page.getByTestId("steer-send").click();
	await expect(input).toHaveValue("");

	const row = page.locator(".queued-row");
	await expect(row).toHaveCount(1);
	await expect(row.locator(".tag")).toHaveText("steer");
	await expect(row.locator(".qt")).toHaveText("Steer this");
	await expect(row.locator(".x")).toBeDisabled();

	await expect(page.getByTestId("queued-cancel-u1")).toBeEnabled({ timeout: 3000 });
	await expect(page.locator(".queued-row")).toHaveCount(1);
	await expect(page.locator(".queued-row .qt")).toHaveText("Steer this");

	await input.fill("Queue this");
	await page.getByTestId("queue-send").click();
	await expect(input).toHaveValue("");
	await expect
		.poll(async () => sendCalls(await fakeGatewayCalls(page)))
		.toContainEqual(
			expect.objectContaining({
				workspace: "personal",
				conversation: "c1",
				text: "Queue this",
				whenBusy: "followUp",
				attachments: [],
			}),
		);

	await input.fill("Enter steer");
	await input.press("Enter");
	await expect
		.poll(async () => sendCalls(await fakeGatewayCalls(page)))
		.toContainEqual(
			expect.objectContaining({
				text: "Enter steer",
				whenBusy: "steer",
			}),
		);
	const sends = sendCalls(await fakeGatewayCalls(page));
	expect(sends[0]).toMatchObject({
		workspace: "personal",
		conversation: "c1",
		text: "Steer this",
		whenBusy: "steer",
		attachments: [],
	});
});

test("queued inbox rows cancel with withdraw, disable while pending and keep failures", async ({
	page,
}) => {
	const first = conversation("c1", "Running session", { running: true });
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 30,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries: [textEntry(1, "Existing")],
							docs: {
								"pi.inbox": {
									items: [
										{
											id: "u1",
											mode: "followUp",
											content: "Wait please",
										},
										{ id: "u2", mode: "steer", content: "Now please" },
										{ id: "w1", mode: "write", content: "Hidden draft" },
									],
								},
							},
						},
					},
				},
			],
		},
		gates: ["withdraw_submission"],
		withdrawErrors: { u2: "gateway: withdraw refused" },
	});
	await expect(page.getByTestId("queued-u1")).toContainText("queued");
	await expect(page.getByTestId("queued-u1")).toContainText("Wait please");
	await expect(page.getByTestId("queued-u2")).toContainText("steer");
	await expect(page.getByTestId("queued-u2")).toContainText("Now please");
	await expect(page.getByTestId("queued-rows")).not.toContainText("Hidden draft");

	await page.getByTestId("queued-cancel-u1").click();
	await expect(page.getByTestId("queued-cancel-u1")).toBeDisabled();
	await releaseFakeGate(page, "withdraw_submission");
	await expect(page.getByTestId("queued-u1")).toHaveCount(0);
	let calls = await fakeGatewayCalls(page);
	expect(calls.find((call) => call.method === "withdraw_submission")?.args[0]).toEqual({
		workspace: "personal",
		conversation: "c1",
		submissionId: "u1",
	});

	await page.getByTestId("queued-cancel-u2").click();
	await releaseFakeGate(page, "withdraw_submission");
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: withdraw refused");
	await expect(page.getByTestId("queued-u2")).toBeVisible();
	calls = await fakeGatewayCalls(page);
	expect(
		calls.filter((call) => call.method === "withdraw_submission").map((call) => call.args[0]),
	).toContainEqual({ workspace: "personal", conversation: "c1", submissionId: "u2" });
});

test("running send failure restores text and attachments; steerless Enter queues", async ({
	page,
}) => {
	const first = conversation("c1", "Running session", { running: true });
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		conversationErrors: { send: "gateway: queue refused" },
	});
	const input = page.getByTestId("composer-input");
	await page.getByTestId("attach-input").setInputFiles({
		name: "notes.md",
		mimeType: "text/markdown",
		buffer: Buffer.from("hey"),
	});
	await expect(page.locator(".att")).toContainText("notes.md");
	await expect(page.locator(".att")).not.toContainText("uploading");
	await input.fill("Will fail queue");
	await page.getByTestId("queue-send").click();
	await expect(page.getByTestId("conversation-error")).toContainText("gateway: queue refused", {
		timeout: 2000,
	});
	await expect(input).toHaveValue("Will fail queue");
	await expect(page.locator(".att")).toContainText("notes.md");
	await expect(page.locator(".queued-row")).toHaveCount(0);
	expect(sendCalls(await fakeGatewayCalls(page))[0]).toMatchObject({
		text: "Will fail queue",
		whenBusy: "followUp",
		attachments: ["att-1"],
	});

	const second = conversation("c2", "No steer", { running: true });
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([second], {
				capabilities: { steer: false, subagents: false, sandbox: "" },
			}),
		},
		entries: { "personal/c2": [textEntry(1, "Existing")] },
	});
	await expect(page.getByTestId("steer-send")).toBeDisabled();
	await page.getByTestId("composer-input").fill("Queue only");
	await expect(page.getByTestId("queue-send")).toBeEnabled();
	await page.getByTestId("composer-input").press("Enter");
	await expect
		.poll(async () => sendCalls(await fakeGatewayCalls(page)))
		.toContainEqual(expect.objectContaining({ text: "Queue only", whenBusy: "followUp" }));
});

test("uploads multiple attachments with chips, removes one, drafts metadata and sends ids", async ({
	page,
}) => {
	const first = conversation("c1", "Upload session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		gates: ["upload_attachment:photo.png", "upload_attachment:notes.md"],
	});
	const input = page.getByTestId("composer-input");
	await page.getByTestId("attach-input").setInputFiles([
		{
			name: "photo.png",
			mimeType: "image/png",
			buffer: Buffer.from([1, 2, 3, 4]),
		},
		{
			name: "notes.md",
			mimeType: "text/markdown",
			buffer: Buffer.from("hello"),
		},
	]);
	await expect(page.locator(".att")).toHaveCount(2);
	await expect(page.locator(".att").filter({ hasText: "photo.png" })).toContainText("uploading");
	await expect(page.locator(".att").filter({ hasText: "notes.md" })).toContainText("uploading");
	await expect(page.getByTestId("composer-status")).toHaveText("Uploading…");
	await expect(page.getByTestId("send")).toBeDisabled();

	await releaseFakeGate(page, "upload_attachment:photo.png");
	await releaseFakeGate(page, "upload_attachment:notes.md");
	await expect(page.locator(".att-uploading")).toHaveCount(0);
	await expect(page.locator(".att").filter({ hasText: "photo.png" })).toContainText("4 B");
	await expect(page.locator(".att").filter({ hasText: "notes.md" })).toContainText("5 B");
	await expect(page.getByTestId("send")).toBeEnabled();

	await input.fill("See it");
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "save_draft")
					?.args[0],
			{ timeout: 2000 },
		)
		.toMatchObject({
			workspace: "personal",
			conversation: "c1",
			text: "See it",
			attachments: [
				expect.objectContaining({ name: "photo.png", size: 4, mime: "image/png" }),
				expect.objectContaining({
					name: "notes.md",
					size: 5,
					mime: "text/markdown",
				}),
			],
		});
	await page.locator(".att").filter({ hasText: "notes.md" }).getByRole("button").click();
	await expect(page.locator(".att").filter({ hasText: "notes.md" })).toHaveCount(0);
	await expect
		.poll(
			async () => {
				const drafts = (await fakeGatewayCalls(page)).filter(
					(call) => call.method === "save_draft",
				);
				return drafts.at(-1)?.args[0];
			},
			{ timeout: 2000 },
		)
		.toMatchObject({
			attachments: [expect.objectContaining({ name: "photo.png" })],
		});
	const draftCalls = (await fakeGatewayCalls(page)).filter(
		(call) => call.method === "save_draft",
	);
	const draftCall = draftCalls.at(-1);
	const savedPhoto = (
		draftCall?.args[0] as { attachments?: { id: string; name: string }[] } | undefined
	)?.attachments?.find((item) => item.name === "photo.png");
	expect(savedPhoto?.id).toBeTruthy();
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
	await expect(page.locator(".att")).toHaveCount(0);
	await expect
		.poll(async () => sendCalls(await fakeGatewayCalls(page)))
		.toContainEqual(
			expect.objectContaining({
				text: "See it",
				whenBusy: null,
				attachments: [savedPhoto?.id],
			}),
		);
});

test("restores draft attachments without upload, fails a bad file and sends attachment-only", async ({
	page,
}) => {
	const first = conversation("c1", "Draft files");
	const stamp = Date.UTC(2026, 0, 2, 14, 2);
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				draft: {
					text: "",
					attachments: [{ id: "a1", name: "notes.md", size: 3, mime: "text/markdown" }],
					updatedAt: stamp,
				},
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		gates: ["upload_attachment:slow.png"],
		uploadErrors: { "bad.txt": "empty files carry nothing" },
	});
	await expect(page.locator(".att")).toContainText("notes.md");
	await expect(page.locator(".att")).toContainText("3 B");
	await expect(page.getByTestId("draft-stamp")).toContainText("draft ·");
	await page.waitForTimeout(100);
	expect((await fakeGatewayCalls(page)).some((call) => call.method === "upload_attachment")).toBe(
		false,
	);

	await page.getByTestId("attach-input").setInputFiles({
		name: "bad.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("x"),
	});
	await expect(page.locator(".att").filter({ hasText: "bad.txt" })).toContainText(
		"empty files carry nothing",
		{
			timeout: 2000,
		},
	);
	await page.locator(".att").filter({ hasText: "bad.txt" }).getByRole("button").click();
	await expect(page.locator(".att").filter({ hasText: "bad.txt" })).toHaveCount(0);

	await page.getByTestId("attach-input").setInputFiles({
		name: "slow.png",
		mimeType: "image/png",
		buffer: Buffer.from([1, 2]),
	});
	await expect(page.locator(".att").filter({ hasText: "slow.png" })).toContainText("uploading");
	await page.locator(".att").filter({ hasText: "slow.png" }).getByRole("button").click();
	await expect(page.locator(".att").filter({ hasText: "slow.png" })).toHaveCount(0);
	await releaseFakeGate(page, "upload_attachment:slow.png");
	await page.waitForTimeout(300);
	await expect(page.locator(".att").filter({ hasText: "slow.png" })).toHaveCount(0);
	await expect(page.locator(".att")).toHaveCount(1);

	await page.getByTestId("send").click();
	await expect(page.locator(".att")).toHaveCount(0);
	await expect(page.getByTestId("composer-input")).toHaveValue("");
	await expect
		.poll(async () => sendCalls(await fakeGatewayCalls(page)))
		.toContainEqual(
			expect.objectContaining({
				text: "",
				whenBusy: null,
				attachments: ["a1"],
			}),
		);
});

test("renders user image thumbnails with captions and keeps other attached lines", async ({
	page,
}) => {
	const first = conversation("c1", "Images");
	const entries = [
		{
			id: 1,
			kind: "acornd.message",
			model: [
				{
					content: [
						{
							type: "text",
							text: "The layout breaks at 900px. Two shots:\nAttached: photo.png (1.2 MB)\nAttached: notes.md (3 KB)\nAttached: screen.jpeg (210 KB)",
						},
						{ type: "image", data: TINY_PNG, mimeType: "image/png" },
						{ type: "image", data: TINY_PNG, mimeType: "image/svg+xml" },
						{ type: "image", data: TINY_PNG, mimeType: "image/jpeg" },
					],
				},
			],
		},
		{
			id: 2,
			kind: "acornd.message",
			model: [
				{
					content: [{ type: "image", data: TINY_PNG, mimeType: "image/webp" }],
				},
			],
		},
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": entries },
	});
	const bubble = page.getByTestId("entry-1").locator(".msg-user");
	await expect(bubble).toContainText("The layout breaks at 900px. Two shots:");
	await expect(bubble).toContainText("Attached: notes.md (3 KB)");
	await expect(bubble).not.toContainText("Attached: photo.png");
	await expect(bubble).not.toContainText("Attached: screen.jpeg");
	const entry1Thumbs = bubble.locator(".thumb");
	await expect(entry1Thumbs).toHaveCount(2);
	await expect(entry1Thumbs.nth(0).locator("img")).toHaveAttribute("alt", "photo.png");
	await expect(entry1Thumbs.nth(0).locator("img")).toHaveAttribute(
		"src",
		/^data:image\/png;base64,/,
	);
	await expect(entry1Thumbs.nth(0).locator(".cap")).toContainText("photo.png");
	await expect(entry1Thumbs.nth(0).locator(".cap")).toContainText("1.2 MB");
	await expect(entry1Thumbs.nth(1).locator("img")).toHaveAttribute("alt", "screen.jpeg");
	await expect(entry1Thumbs.nth(1).locator(".cap")).toContainText("210 KB");
	const imageOnly = page.getByTestId("entry-2").locator(".msg-user");
	await expect(imageOnly.locator(".thumb")).toHaveCount(1);
	await expect(imageOnly.locator("img")).toHaveAttribute("src", /^data:image\/webp;base64,/);
});

test("renders sender tags with the source conversation title and keeps author names", async ({
	page,
}) => {
	const first = conversation("c1", "Current session");
	const source = conversation("c2", "Fixture drift in wire tests");
	const entries = [
		{
			id: 1,
			kind: "pi.user",
			model: [{ content: "[from conversation c2] Check the wire tests after the hub fix." }],
		},
		{
			id: 2,
			kind: "acornd.message",
			model: [{ content: "Run the migration on staging first." }],
			data: { author: { email: "sofia@example.com", name: "Sofia" } },
		},
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first, source]) },
		entries: { "personal/c1": entries },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 30,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: { entries, docs: {} },
						acornd: {
							senders: {
								"1": { conversationId: "c2", name: "reviewer", kind: "task" },
							},
						},
					},
				},
			],
		},
	});
	const sender = page.getByTestId("entry-1").getByTestId("sender");
	await expect(sender).toContainText("reviewer");
	await expect(sender).toContainText("task");
	await expect(sender).toContainText("Fixture drift in wire tests");
	await expect(page.getByTestId("entry-1").locator(".msg-user")).toContainText(
		"Check the wire tests after the hub fix.",
	);
	await expect(page.getByTestId("entry-1").locator(".msg-user")).not.toContainText(
		"[from conversation",
	);
	await expect(page.getByTestId("entry-2").locator(".author")).toHaveText("Sofia");
});

test("folds settled tools, keeps running and failed open and shows diagnostics counts", async ({
	page,
}) => {
	const first = conversation("c1", "Tools", { running: true });
	const longOutput = Array.from({ length: 8 }, (_, index) => `done line ${index + 1}`).join("\n");
	const failedOutput = Array.from({ length: 6 }, (_, index) => `fail line ${index + 1}`).join(
		"\n",
	);
	const runningOutput = Array.from({ length: 6 }, (_, index) => `live line ${index + 1}`).join(
		"\n",
	);
	const entries = [
		{
			id: 1,
			kind: "pi.tool-result",
			model: [
				{
					content: [{ type: "text", text: longOutput }],
					toolName: "rg",
					toolCallId: "call-rg",
				},
			],
		},
		{
			id: 2,
			kind: "pi.tool-result",
			model: [
				{
					content: [{ type: "text", text: failedOutput }],
					toolName: "go test",
					toolCallId: "call-test",
					isError: true,
				},
			],
			data: {
				diagnostics: [
					{ severity: "error", message: "one" },
					{ severity: "error", message: "two" },
					{ severity: "info", message: "note" },
				],
			},
		},
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": entries },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 30,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries,
							docs: {
								"pi.live": {
									tools: [
										{
											callId: "call-live",
											name: "bash",
											status: "running",
											output: runningOutput,
										},
									],
								},
							},
						},
					},
				},
			],
		},
	});
	const doneTool = page.getByTestId("tool-rg");
	await expect(doneTool.locator(".tool-body .line")).toHaveCount(4);
	await expect(doneTool.locator(".tool-foot")).toHaveText("4 more lines");
	await expect(doneTool).not.toContainText("done line 8");
	await doneTool.locator(".tool-foot").click();
	await expect(doneTool.locator(".tool-body .line")).toHaveCount(8);
	await expect(doneTool.locator(".tool-foot")).toHaveText("Show less");
	await page.getByTestId("inspector-toggle").click();
	await expect(doneTool.locator(".tool-foot")).toHaveText("Show less");
	await expect(doneTool.locator(".tool-body .line")).toHaveCount(8);

	const failedTool = page.getByTestId("tool-go test");
	await expect(failedTool).toHaveClass(/failed/);
	await expect(failedTool.locator(".tag")).toHaveText("2 errors");
	await expect(failedTool.locator(".tool-body .line")).toHaveCount(6);
	await expect(failedTool.locator(".tool-foot")).toHaveCount(0);

	const liveTool = page.locator(".tool.live");
	await expect(liveTool).toBeVisible({ timeout: 2000 });
	await expect(liveTool.locator(".tool-body .line")).toHaveCount(6);
	await expect(liveTool).toContainText("live line 6");
	await expect(liveTool.locator(".tool-foot")).toHaveCount(0);
	await expect(liveTool.getByRole("button", { name: "Stop" })).toHaveCount(0);
});

test("real inspector shows state values, updates with inbox and pins and toggles", async ({
	page,
}) => {
	const first = conversation("c1", "Inspector session", {
		running: true,
		tokens: 12300,
		cost: 0.42,
		children: ["c2"],
		runsOk: 9,
		runsFailed: 1,
		filesTouched: 4,
	});
	const second = conversation("c2", "Subagent");
	const entries = [
		textEntry(1, "Existing"),
		assistantEntry(2, "Answer", {
			usage: { input: 82000, output: 1000, cacheRead: 0 },
		}),
	];
	const state = workspaceState([first, second], {
		capabilities: { steer: true, subagents: true, sandbox: "bwrap" },
		sandbox: {
			engine: "bwrap",
			version: "0.11",
			status: "ready",
			tools: true,
			isolated: true,
			secrets: [{ name: "TOKEN" }],
		},
		workerUp: true,
		workerPid: 4412,
		run: { startedAt: Date.UTC(2026, 0, 2, 14, 2, 11), elapsedMs: 134000 },
	});
	const idleState = {
		...state,
		conversation: { ...first, running: false },
		conversations: [{ ...first, running: false }, second],
	};
	await openRealConsole(page, {
		workspaceStates: {
			personal: state,
		},
		entries: { "personal/c1": entries },
		gates: ["stream_event:personal/c1:1"],
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 0,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries,
							docs: {
								"pi.inbox": {
									items: [{ id: "u1", mode: "followUp", content: "Wait please" }],
								},
								"pi.usage": {
									models: {
										"anthropic/sonnet-4.5": {
											input: 18000,
											output: 1400,
											totalTokens: 19400,
											cost: { total: 0.42 },
										},
									},
									tools: {},
								},
							},
						},
					},
				},
				{
					delayMs: 0,
					kind: "state",
					data: idleState,
				},
			],
		},
	});
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.getByTestId("inspector-toggle").click();
	const inspector = page.getByTestId("inspector");
	await expect(inspector).toBeVisible();
	const run = inspector.getByTestId("inspector-run");
	await expect(run).toContainText("state");
	await expect(run).toContainText("running");
	await expect(run).toContainText("elapsed");
	await expect(run).toContainText("2m 14s");
	await expect(run).toContainText("model");
	await expect(run).toContainText("sonnet-4.5");
	await expect(run).toContainText("thinking");
	await expect(run).toContainText("medium");
	await expect(run).toContainText("engine");
	await expect(run).toContainText("bwrap");
	await expect(run).toContainText("pid 4412");
	await expect(run).toContainText("queued");
	await expect(run).toContainText("1");

	const usage = inspector.getByTestId("inspector-usage");
	await expect(usage).toContainText("18k tok");
	await expect(usage).toContainText("1.4k tok");
	await expect(usage).toContainText("12.3k tok");
	await expect(usage).toContainText("$0.42");
	await expect(usage).toContainText("82k / 200k");
	await expect(usage.locator(".bar i")).toHaveAttribute("style", /width: 41%/);

	const session = inspector.getByTestId("inspector-session");
	await expect(session).toContainText("9 ok · 1 failed");
	await expect(session).toContainText("subagents");
	await expect(session).toContainText("1");
	await expect(session).toContainText("files touched");
	await expect(session).toContainText("4");

	await page.getByTestId("model-chip").click();
	await page.getByTestId("model-option-opus-4.5").click();
	await expect(run).toContainText("opus-4.5");

	await page.getByTestId("inspector-toggle").click();
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.getByTestId("inspector-toggle").click();
	await expect(page.getByTestId("inspector")).toBeVisible();
	await releaseFakeGate(page, "stream_event:personal/c1:1");
	await expect(run).toContainText("idle");
});
