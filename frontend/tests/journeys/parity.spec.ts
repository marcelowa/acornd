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
		workerUp?: boolean;
		workerError?: string;
		draft?: unknown;
		sandbox?: unknown;
		engines?: unknown[];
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
		...(options.engines === undefined ? {} : { engines: options.engines }),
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
		...(options.draft === undefined ? {} : { draft: options.draft }),
		...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
		...(options.workerUp === undefined ? {} : { workerUp: options.workerUp }),
		...(options.workerError === undefined ? {} : { workerError: options.workerError }),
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

function assistantEntry(id: number, blocks: unknown[], extra: Record<string, unknown> = {}) {
	return {
		id,
		kind: "pi.assistant",
		model: [{ content: blocks, ...extra }],
	};
}

function assistantText(id: number, text: string, extra: Record<string, unknown> = {}) {
	return assistantEntry(id, [{ type: "text", text }], extra);
}

function toolEntry(id: number, output: string, name = "go test") {
	return {
		id,
		kind: "pi.tool-result",
		model: [{ content: output, toolName: name, toolCallId: "call-1" }],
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

async function openCompact(page: Page, options: FakeGatewayOptions) {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		layout: "compact",
		host: "mobile",
		...options,
	});
	await openApp(page);
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

async function installClipboard(page: Page): Promise<void> {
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
}

async function copiedText(page: Page): Promise<string[]> {
	return await page.evaluate(() => (window as unknown as { __copied?: string[] }).__copied ?? []);
}

test("renders rich markdown, custom fences, diagrams, callouts and checklists", async ({
	page,
}) => {
	const first = conversation("c1", "Markdown session");
	const markdown = [
		"> [!WARNING]",
		"> careful **now**",
		"",
		"- [x] done",
		"- [ ] waiting",
		"",
		"```steps",
		"done: read it",
		"doing: build it",
		"blocked: on the key",
		"todo: run it",
		"```",
		"",
		"```matrix",
		"target | unit | e2e",
		"linux | pass | fail",
		"mac | skip | pass",
		"```",
		"",
		"```stats",
		"commit: 244e804",
		"diff: +414 −75",
		"```",
		"",
		"```tree",
		"ui/src/chart.tsx",
		"ui/src/chart.css",
		"```",
		"",
		"```chart",
		"passes: 131",
		"fails: 5",
		"```",
		"",
		"```spark",
		"1 4 2 8",
		"```",
		"",
		"```mermaid",
		"graph TD",
		"  A[Reply] --> B[Draw]",
		"```",
		"",
		"| a | b |",
		"| - | - |",
		"| 1 | 2 |",
		"",
		"```ts",
		"const x = 1;",
		"```",
		"",
		"[link](https://example.com)",
		"",
		"<script>alert(1)</script>",
		"",
		"![refused](https://example.com/x.png)",
	].join("\n");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [assistantText(1, markdown)],
		},
	});
	const entry = page.getByTestId("entry-1");
	await expect(entry.locator(".callout-warning")).toContainText("Warning");
	await expect(entry.locator(".task-list")).toContainText("1/2");
	for (const kind of ["done", "doing", "blocked", "todo"]) {
		await expect(entry.locator(`.step-${kind}`)).toBeVisible();
	}
	await expect(entry.locator(".matrix")).toContainText("pass");
	await expect(entry.locator(".stats")).toContainText("+414 −75");
	await expect(entry.locator(".tree")).toContainText("chart.tsx");
	await expect(entry.locator(".chart-block")).toContainText("131");
	await expect(entry.locator(".spark-block")).toBeVisible();
	await expect(entry.locator("table")).toContainText("2");
	await expect(entry.locator(".code-block")).toContainText("const x = 1;");
	const link = entry.getByRole("link", { name: "link" });
	await expect(link).toHaveAttribute("target", "_blank");
	await expect(link).toHaveAttribute("rel", "noreferrer noopener");
	const beforeLink = page.url();
	await link.click();
	await expect
		.poll(async () =>
			(await callsWith(page, "open_url")).map(
				(call) => (call.args[0] as { url?: string }).url,
			),
		)
		.toEqual(["https://example.com"]);
	expect(page.url()).toBe(beforeLink);
	await expect(entry).toBeVisible();
	await expect(entry.locator("script")).toHaveCount(0);
	await expect(entry.locator("img")).toHaveCount(0);
	await expect(entry).toContainText("<script>alert(1)</script>");
	await expect(entry.locator(".mermaid-block")).toHaveAttribute("data-state", "drawn", {
		timeout: 15_000,
	});
	await expect(entry.locator(".mermaid-drawing svg")).toBeVisible();
	const beforeTheme = await page.locator("html").getAttribute("data-theme");
	await page.getByTestId("theme-toggle").click();
	await expect(page.locator("html")).toHaveAttribute(
		"data-theme",
		beforeTheme === "dark" ? "light" : "dark",
	);
	await expect(entry.locator(".mermaid-drawing svg")).toBeVisible();
});

test("refuses broken charts, keeps open fences as text and toggles Raw", async ({ page }) => {
	const first = conversation("c1", "Raw session", true);
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				assistantText(1, "**bold** text"),
				assistantText(2, "```chart\nnot a count\n```"),
			],
		},
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 30,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries: [
								assistantText(1, "**bold** text"),
								assistantText(2, "```chart\nnot a count\n```"),
							],
							docs: {
								"pi.live": {
									generation: {
										message: {
											content: [
												{
													type: "text",
													text: "prose\n\n```chart\npasses: 4",
												},
											],
										},
									},
								},
							},
						},
					},
				},
			],
		},
	});
	const entry = page.getByTestId("entry-1");
	await expect(entry.locator("strong")).toHaveText("bold");
	await entry.hover();
	await entry.getByRole("button", { name: "Raw" }).click();
	await expect(entry.locator("strong")).toHaveCount(0);
	await expect(entry).toContainText("**bold** text");
	await entry.getByRole("button", { name: "Formatted" }).click();
	await expect(entry.locator("strong")).toHaveText("bold");
	await expect(page.getByTestId("entry-2")).toContainText(
		"Chart not drawn: a line that is not `name: number`",
	);
	await expect(page.getByTestId("entry-live").locator(".chart-block")).toHaveCount(0);
});

test("copies markdown source, redacted thinking, ANSI tool output and summary markdown", async ({
	page,
}) => {
	const first = conversation("c1", "Copy session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				assistantText(1, "**source** words"),
				assistantEntry(2, [
					{ type: "thinking", redacted: true },
					{ type: "text", text: "reply" },
				]),
				toolEntry(3, "\u001b[31mfailed\u001b[0m\nplain"),
				{
					id: 4,
					kind: "pi.compaction",
					model: [
						{
							content: "compacted into summary:\n<summary>**Summary** body</summary>",
						},
					],
				},
			],
		},
	});
	await installClipboard(page);
	const entry1 = page.getByTestId("entry-1");
	await entry1.hover();
	await entry1.getByRole("button", { name: "Copy" }).click();

	const entry2 = page.getByTestId("entry-2");
	await entry2.getByTestId("thinking-toggle").click();
	await expect(entry2.locator(".think-text")).toHaveText("Hidden by safety filters.");
	await entry2.getByRole("button", { name: "Copy thinking" }).click();

	const tool = page.getByTestId("tool-go test");
	await expect(tool.locator(".tool-body")).toContainText("failed");
	await expect(tool.locator(".tool-body")).not.toContainText("\u001b");
	await tool.getByRole("button", { name: "Copy tool output" }).click();

	const summary = page.getByTestId("summary-card");
	await expect(summary).toContainText("Context compacted");
	await summary.getByRole("button", { name: "Show summary" }).click();
	await expect(summary.locator("strong")).toHaveText("Summary");
	await summary.getByRole("button", { name: "Copy summary" }).click();
	await expect
		.poll(async () => await copiedText(page))
		.toEqual([
			"**source** words",
			"Hidden by safety filters.",
			"failed\nplain",
			"**Summary** body",
		]);
});

test("renders sender markdown and hides controls on a live reply", async ({ page }) => {
	const first = conversation("c1", "Sender session", true);
	const entries = [
		{
			id: 1,
			kind: "pi.user",
			model: [{ content: "[from conversation c2] **bold** sender" }],
		},
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": entries },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 20,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries,
							docs: {
								"pi.live": {
									generation: {
										message: {
											content: [{ type: "text", text: "**partial**" }],
										},
									},
								},
							},
						},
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
	await expect(page.getByTestId("entry-1").locator(".msg-user strong")).toHaveText("bold");
	await expect(page.getByTestId("sender")).toContainText("reviewer");
	const live = page.getByTestId("entry-live");
	await expect(live).toBeVisible();
	await expect(live.locator(".entry-actions")).toHaveCount(0);
	await expect(live.getByRole("button", { name: "Copy" })).toHaveCount(0);
});

test("answers and cancels a mid-run secret request without putting the value in the transcript", async ({
	page,
}) => {
	const first = conversation("c1", "Secret session", true);
	const engines = [
		{
			name: "bwrap",
			default: true,
			isolated: true,
			installed: true,
			substitutes: true,
		},
	];
	const secretEvents: FakeGatewayOptions["streamEvents"] = {
		"personal/c1": [
			{
				delayMs: 20,
				kind: "secret",
				data: {
					kind: "request",
					requestId: "s1",
					conversationId: "c1",
					name: "GITHUB_TOKEN",
					description: "release script",
					hosts: ["api.github.com"],
					substitution: { headers: true, query: false, body: false },
					placeholder: "$MSB_GITHUB_TOKEN",
					format: "ghp_ prefix",
				},
			},
		],
	};
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				engines,
				sandbox: { engine: "bwrap", status: "ready", tools: true },
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: secretEvents,
	});
	const dialog = page.getByTestId("secret-request-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText("Set GITHUB_TOKEN");
	await expect(dialog).toContainText("allowed hosts (required)");
	await expect(dialog).toContainText("The value stays on the host");
	await expect(dialog.getByTestId("secret-request-sub-headers")).toBeChecked();
	await expect(dialog.getByTestId("secret-request-sub-query")).not.toBeChecked();
	await expect(dialog.getByTestId("secret-request-destination")).toHaveText(
		"api.github.com · headers",
	);
	await expect(dialog.getByTestId("secret-request-placeholder")).toHaveValue("$MSB_GITHUB_TOKEN");
	await expect(dialog.getByTestId("secret-request-format")).toHaveValue("ghp_ prefix");
	await expect(dialog.getByTestId("secret-query-body-warning")).toHaveCount(0);
	await expect(dialog.getByRole("button", { name: "Save secret" })).toBeDisabled();
	const value = dialog.getByTestId("secret-request-value");
	await expect(value).toHaveAttribute("type", "text");
	await value.fill("ghp_secret_value");
	await dialog.getByTestId("secret-request-sub-query").check();
	await expect(dialog.getByTestId("secret-query-body-warning")).toContainText(
		"Query and body values can appear in upstream logs, browser history, or caches.",
	);
	await expect(dialog.getByTestId("secret-request-destination")).toHaveText(
		"api.github.com · headers, query",
	);
	await dialog.getByTestId("secret-request-placeholder").fill("123456789");
	await dialog.getByTestId("secret-request-format").fill("9-digit ID number");
	await dialog.getByRole("button", { name: "Save secret" }).click();
	await expect(dialog).toHaveCount(0);
	await expect
		.poll(async () =>
			(await callsWith(page, "answer_secret_request")).map((call) => call.args[0]),
		)
		.toEqual([
			{
				workspace: "personal",
				conversation: "c1",
				requestId: "s1",
				input: {
					value: "ghp_secret_value",
					description: "release script",
					hosts: ["api.github.com"],
					scope: "workspace",
					substitution: { headers: true, query: true, body: false },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
			},
		]);
	await expect(page.getByTestId("transcript")).not.toContainText("ghp_secret_value");

	await page.reload();
	await openApp(page);
	const cancelDialog = page.getByTestId("secret-request-dialog");
	await expect(cancelDialog).toBeVisible();
	await cancelDialog.getByRole("button", { name: "Cancel request" }).click();
	await expect(cancelDialog).toHaveCount(0);
	await expect
		.poll(async () =>
			(await callsWith(page, "cancel_secret_request")).map((call) => call.args[0]),
		)
		.toEqual([{ workspace: "personal", conversation: "c1", requestId: "s1" }]);
});

test("answers an existing secret request with a blank value and keeps stored metadata", async ({
	page,
}) => {
	const first = conversation("c1", "Portal session", true);
	const engines = [
		{
			name: "bwrap",
			default: true,
			isolated: true,
			installed: true,
			substitutes: true,
		},
	];
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				engines,
				sandbox: { engine: "bwrap", status: "ready", tools: true },
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 10,
					kind: "secret",
					data: {
						kind: "request",
						requestId: "s2",
						conversationId: "c1",
						name: "PORTAL_ID",
						description: "sign in to the portal",
						hosts: ["portal.example.org"],
						substitution: { headers: false, query: false, body: true },
						placeholder: "123456789",
						format: "9-digit ID number",
						existing: true,
					},
				},
			],
		},
	});
	const dialog = page.getByTestId("secret-request-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByTestId("secret-request-value")).toHaveAttribute(
		"placeholder",
		"leave blank to keep the stored value",
	);
	await expect(dialog.getByTestId("secret-request-destination")).toHaveText(
		"portal.example.org · body",
	);
	await expect(dialog.getByTestId("secret-query-body-warning")).toBeVisible();
	await dialog.getByRole("button", { name: "Save secret" }).click();
	await expect(dialog).toHaveCount(0);
	await expect
		.poll(async () =>
			(await callsWith(page, "answer_secret_request")).map((call) => call.args[0]),
		)
		.toEqual([
			{
				workspace: "personal",
				conversation: "c1",
				requestId: "s2",
				input: {
					value: "",
					description: "sign in to the portal",
					hosts: ["portal.example.org"],
					scope: "workspace",
					substitution: { headers: false, query: false, body: true },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
			},
		]);
});

test("shows a server refusal on the secret request card and keeps the entered fields", async ({
	page,
}) => {
	const first = conversation("c1", "Refused session", true);
	const refusal =
		"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";
	const engines = [
		{
			name: "microsandbox",
			default: true,
			isolated: true,
			installed: true,
			substitutes: true,
		},
	];
	await openRealConsole(page, {
		secretErrors: { answer: refusal },
		workspaceStates: {
			personal: workspaceState([first], {
				engines,
				sandbox: { engine: "microsandbox", status: "ready", tools: true },
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 10,
					kind: "secret",
					data: {
						kind: "request",
						requestId: "s3",
						conversationId: "c1",
						name: "GITHUB_TOKEN",
						description: "release script",
						hosts: ["api.github.com"],
						substitution: { headers: true, query: false, body: false },
						placeholder: "$MSB_GITHUB_TOKEN",
					},
				},
			],
		},
	});
	const dialog = page.getByTestId("secret-request-dialog");
	await expect(dialog).toBeVisible();
	await dialog.getByTestId("secret-request-value").fill("ghp_secret_value");
	await dialog.getByTestId("secret-request-placeholder").fill("123456789");
	await dialog.getByTestId("secret-request-format").fill("9-digit ID number");
	await dialog.getByRole("button", { name: "Save secret" }).click();
	await expect(dialog.getByRole("alert")).toHaveText(refusal);
	await expect(dialog).toBeVisible();
	await expect(dialog.getByTestId("secret-request-placeholder")).toHaveValue("123456789");
	await expect(dialog.getByTestId("secret-request-format")).toHaveValue("9-digit ID number");
	await expect(dialog.getByTestId("secret-request-value")).toHaveValue("ghp_secret_value");
	await expect(dialog.getByTestId("secret-request-sub-headers")).toBeChecked();
	await expect(page.getByTestId("transcript")).not.toContainText("ghp_secret_value");
});

test("filters slash commands, wraps arrows, completes on Enter, hides on Escape and shows overflow", async ({
	page,
}) => {
	const first = conversation("c1", "Slash session");
	const commands = [
		{ name: "compact", description: "Compact the context now", source: "builtin" },
		{
			name: "context",
			description: "Show what the model saw",
			source: "workspace",
			argumentHint: "[turn]",
		},
		{ name: "review", description: "Review the diff", source: "workspace" },
		...Array.from({ length: 9 }, (_, index) => ({
			name: `extra-${index}`,
			description: `Extra ${index}`,
			source: "builtin",
		})),
	];
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		commands,
	});
	expect((await callsWith(page, "fetch_commands"))[0]?.args[0]).toEqual({
		workspace: "personal",
	});
	const input = page.getByTestId("composer-input");
	await input.fill("/");
	const menu = page.getByTestId("slash-menu");
	await expect(menu).toBeVisible();
	await expect(menu.getByRole("option")).toHaveCount(8);
	await expect(menu).toContainText("+4 more — keep typing to narrow");
	await input.press("Escape");
	await expect(menu).toHaveCount(0);

	await input.fill("/co");
	await expect(menu).toContainText("/compact");
	await expect(menu).toContainText("/context");
	await expect(menu).not.toContainText("/review");
	await expect(menu.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
	await input.press("ArrowDown");
	await expect(menu.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
	await input.press("ArrowDown");
	await expect(menu.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
	await input.press("ArrowUp");
	await expect(menu.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
	await input.press("Enter");
	await expect(input).toHaveValue("/context ");
	await expect(menu).toHaveCount(0);

	await input.fill("/co");
	await expect(menu).toBeVisible();
	await input.press("Escape");
	await expect(menu).toHaveCount(0);
	await input.type("m");
	await expect(menu).toBeVisible();
	await expect(menu).toContainText("/compact");
});

test("refuses attachments over the client caps with failed chips and no upload or draft", async ({
	page,
}) => {
	const first = conversation("c1", "Attachment session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	await page.evaluate(() => {
		const original = Object.getOwnPropertyDescriptor(File.prototype, "size");
		Object.defineProperty(File.prototype, "size", {
			configurable: true,
			get(this: File) {
				if (this.name === "huge.bin") return 100 * 1024 * 1024 + 1;
				return original?.get?.call(this) ?? 0;
			},
		});
	});
	await page.getByTestId("attach-input").setInputFiles({
		name: "huge.bin",
		mimeType: "application/octet-stream",
		buffer: Buffer.from("x"),
	});
	await expect(page.locator(".att")).toContainText("100 MB at most");
	expect((await callsWith(page, "upload_attachment")).length).toBe(0);

	await page.getByTestId("attach-input").setInputFiles(
		Array.from({ length: 21 }, (_, index) => ({
			name: `note-${index}.txt`,
			mimeType: "text/plain",
			buffer: Buffer.from("x"),
		})),
	);
	await expect(page.locator(".att-failed")).toHaveCount(22);
	await expect(page.locator(".att").filter({ hasText: "note-0.txt" })).toContainText(
		"20 files at most",
	);
	expect((await callsWith(page, "upload_attachment")).length).toBe(0);
	expect((await callsWith(page, "save_draft")).length).toBe(0);
});

test("applies the cross-machine draft rule and flushes on visibility hide", async ({ page }) => {
	const first = conversation("c1", "Draft session");
	const base = Date.now();
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				draft: { text: "Initial", attachments: [], updatedAt: base },
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 1400,
					kind: "state",
					data: workspaceState([first], {
						draft: {
							text: "From the laptop",
							attachments: [],
							updatedAt: base + 60000,
						},
					}),
				},
				{
					delayMs: 2000,
					kind: "state",
					data: workspaceState([first], {
						draft: { text: "", attachments: [], updatedAt: base + 120000 },
					}),
				},
			],
		},
	});
	const input = page.getByTestId("composer-input");
	await expect(input).toHaveValue("Initial");
	await input.fill("Local edit");
	await expect
		.poll(async () => (await callsWith(page, "save_draft")).length, { timeout: 2500 })
		.toBeGreaterThan(0);
	await expect(input).toHaveValue("From the laptop", { timeout: 3000 });
	await expect(input).toHaveValue("", { timeout: 3000 });

	await input.fill("Flush on hide");
	await page.evaluate(() => {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => "hidden",
		});
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await expect
		.poll(async () =>
			(await callsWith(page, "save_draft_keepalive")).map((call) => call.args[0]),
		)
		.toContainEqual({
			workspace: "personal",
			conversation: "c1",
			text: "Flush on hide",
			attachments: [],
		});
});

test("shows the composer context meter, a threshold Compact button and context text in the dialog", async ({
	page,
}) => {
	const first = conversation("c1", "Context session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				textEntry(1, "Existing"),
				assistantEntry(2, [{ type: "text", text: "Answer" }], {
					usage: { input: 82000, output: 1000, cacheRead: 0 },
				}),
			],
		},
	});
	await expect(page.getByTestId("composer-context")).toHaveText("82.0k tok of 200.0k tok (41%)");
	await expect(page.getByTestId("composer-compact")).toHaveCount(0);

	await page.reload();
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				textEntry(1, "Existing"),
				assistantEntry(2, [{ type: "text", text: "Answer" }], {
					usage: { input: 150000, output: 1000, cacheRead: 0 },
				}),
			],
		},
	});
	await expect(page.getByTestId("composer-context")).toHaveText("150.0k tok of 200.0k tok (75%)");
	await page.getByTestId("composer-compact").click();
	const dialog = page.getByTestId("compact-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText("150.0k tok of 200.0k tok (75%)");
	expect((await callsWith(page, "compact_preview")).length).toBe(1);
});

test("sends on Enter on a fine pointer but inserts a newline on a coarse pointer", async ({
	page,
}) => {
	const first = conversation("c1", "Keyboard session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	const input = page.getByTestId("composer-input");
	await input.fill("Fine send");
	await input.press("Enter");
	await expect.poll(async () => (await callsWith(page, "send_message")).length).toBe(1);

	await page.reload();
	await openRealConsole(page, {
		kind: "tauri",
		savedGateway,
		host: "desktop",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
		workspaceStates: { personal: workspaceState([first]) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	const coarseInput = page.getByTestId("composer-input");
	await coarseInput.fill("Coarse line");
	await coarseInput.press("Enter");
	await expect(coarseInput).toHaveValue("Coarse line\n");
	expect((await callsWith(page, "send_message")).length).toBe(0);
	await page.getByTestId("send").click();
	await expect
		.poll(async () => (await callsWith(page, "send_message")).map((call) => call.args[0]))
		.toContainEqual(expect.objectContaining({ text: "Coarse line" }));
});

test("shows the ambient pill, disables the composer when the harness is down and marks landed steers", async ({
	page,
}) => {
	const down = conversation("c1", "Down session");
	await openRealConsole(page, {
		workspaceStates: {
			personal: workspaceState([down], {
				workerUp: false,
				workerError: "harness died",
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	await expect(page.getByTestId("ambient-pill")).toHaveText("harness down");
	await expect(page.getByTestId("ambient-pill")).toHaveAttribute("title", "harness died");
	await expect(page.getByTestId("composer-input")).toBeDisabled();
	await expect(page.getByTestId("composer-input")).toHaveAttribute(
		"placeholder",
		"The harness is down",
	);

	const first = conversation("c1", "Marks session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first]) },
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
										{ id: "i1", mode: "steer", content: "Wait please" },
										{ id: "i2", mode: "followUp", content: "Then this" },
									],
								},
							},
						},
					},
				},
				{
					delayMs: 300,
					kind: "frame",
					data: {
						type: "view",
						conversationId: "c1",
						value: {
							entries: [
								textEntry(1, "Existing"),
								textEntry(2, "Wait please"),
								textEntry(3, "Then this"),
							],
							docs: {},
						},
					},
				},
			],
		},
	});
	await expect(page.getByTestId("queued-i1")).toContainText("waiting for the next turn");
	await expect(page.getByTestId("entry-2")).toContainText("steered this turn");
	await expect(page.getByTestId("entry-3")).toContainText("queued behind the turn");
});

test("reconnecting stream shows the ambient pill while the composer stays usable", async ({
	page,
}) => {
	const first = conversation("c1", "Reconnecting session");
	await openRealConsole(page, {
		workspaceStates: { personal: workspaceState([first], { workerUp: true }) },
		entries: { "personal/c1": [textEntry(1, "Existing")] },
		streamEvents: {
			"personal/c1": [
				{
					delayMs: 20,
					kind: "error",
					data: "gateway stream failed: reset",
					once: true,
				},
				{ delayMs: 1, kind: "closed", data: null, once: true },
			],
		},
	});
	await expect(page.getByTestId("ambient-pill")).toHaveText("reconnecting");
	await expect(page.getByTestId("composer-input")).toBeEnabled();
});

test("compact shell shows context in the compact sheet and keeps the ambient pill", async ({
	page,
}) => {
	const first = conversation("c1", "Compact context");
	await openCompact(page, {
		workspaceStates: { personal: workspaceState([first]) },
		entries: {
			"personal/c1": [
				textEntry(1, "Existing"),
				assistantEntry(2, [{ type: "text", text: "Answer" }], {
					usage: { input: 150000, output: 1000, cacheRead: 0 },
				}),
			],
		},
	});
	await expect(page.getByTestId("composer-context")).toHaveText("150.0k tok of 200.0k tok (75%)");
	await page.getByTestId("composer-compact").click();
	const sheet = page.getByTestId("compact-sheet");
	await expect(sheet).toBeVisible();
	await expect(sheet.getByTestId("compact-context")).toHaveText("150.0k tok of 200.0k tok (75%)");
	await page.getByTestId("compact-cancel").click();
	await expect(sheet).toHaveCount(0);

	await page.reload();
	await openCompact(page, {
		workspaceStates: {
			personal: workspaceState([first], {
				workerUp: false,
				workerError: "harness died",
			}),
		},
		entries: { "personal/c1": [textEntry(1, "Existing")] },
	});
	await expect(page.getByTestId("ambient-pill")).toHaveText("harness down");
	await expect(page.getByTestId("composer-input")).toBeDisabled();
});
