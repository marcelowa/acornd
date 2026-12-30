import { expect, test, type Page } from "@playwright/test";
import type {
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
} from "../../src/bridge";
import { defaultHostCapabilities } from "../../src/capabilities";
import { fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

async function hostState(
	page: Page,
): Promise<{ capabilities: HostCapabilities; layout: LayoutMode }> {
	return await page.evaluate(async () => {
		const bridge = window.__ACORND_TEST_BRIDGE__;
		if (bridge === undefined) throw new Error("missing test bridge");
		return {
			capabilities: await bridge.capabilities(),
			layout: bridge.layoutMode(),
		};
	});
}

const hostCases: Array<{
	name: string;
	capabilities: HostCapabilities;
	layout: LayoutMode;
}> = [
	{
		name: "mobile",
		capabilities: defaultHostCapabilities("mobile"),
		layout: "compact",
	},
	{
		name: "web-compact",
		capabilities: defaultHostCapabilities("web"),
		layout: "compact",
	},
	{
		name: "web-wide",
		capabilities: defaultHostCapabilities("web"),
		layout: "wide",
	},
];

for (const scenario of hostCases) {
	test(`boots with simulated ${scenario.name} capabilities`, async ({ page }) => {
		await installFakeGateway(page, {
			capabilities: scenario.capabilities,
			layout: scenario.layout,
		});
		await openApp(page);
		await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");
		await expect(page.getByTestId("composer-input")).toBeVisible();
		expect(await hostState(page)).toEqual({
			capabilities: scenario.capabilities,
			layout: scenario.layout,
		});
	});
}

test("fake bridge accepts capability overrides and simulates layout and lifecycle events", async ({
	page,
}) => {
	await installFakeGateway(page, {
		host: "web",
		capabilities: { multiGateway: true },
		layout: "compact",
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	const result = await page.evaluate(async () => {
		const bridge = window.__ACORND_TEST_BRIDGE__;
		if (bridge === undefined) throw new Error("missing test bridge");
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: {
					setLayout: (mode: LayoutMode) => void;
					emitLifecycle: (event: LifecycleEvent) => void;
				};
			}
		).__ACORND_TEST_GATEWAY__;
		if (control === undefined) throw new Error("missing test gateway control");
		const seen: unknown[] = [];
		const offLayout = bridge.onLayoutChange((mode) => seen.push({ kind: "layout", mode }));
		const offLifecycle = await bridge.onLifecycle((event) =>
			seen.push({ kind: "lifecycle", event }),
		);
		control.setLayout("wide");
		control.emitLifecycle({ kind: "background" });
		control.emitLifecycle({ kind: "resume" });
		control.emitLifecycle({ kind: "network", online: false });
		offLayout();
		offLifecycle();
		control.setLayout("compact");
		control.emitLifecycle({ kind: "foreground" });
		return {
			capabilities: await bridge.capabilities(),
			layout: bridge.layoutMode(),
			seen,
		};
	});

	expect(result.capabilities).toEqual({
		...defaultHostCapabilities("web"),
		multiGateway: true,
	});
	expect(result.layout).toBe("compact");
	expect(result.seen).toEqual([
		{ kind: "layout", mode: "wide" },
		{ kind: "lifecycle", event: { kind: "background" } },
		{ kind: "lifecycle", event: { kind: "resume" } },
		{ kind: "lifecycle", event: { kind: "network", online: false } },
	]);
});

test("mobile host accepts android-keystore capabilities and hides shortcut hints", async ({
	page,
}) => {
	const capabilities: HostCapabilities = {
		...defaultHostCapabilities("mobile"),
		secureStore: "android-keystore",
	};
	await installFakeGateway(page, {
		capabilities,
		input: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");
	await expect(page.locator(".kbd")).toHaveCount(0);
	expect(await hostState(page)).toEqual({ capabilities, layout: "wide" });
});

const savedGateway = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

const secretAxisCases: Array<{
	name: string;
	capabilities: HostCapabilities;
	input: InputCapabilities;
	layout: LayoutMode;
}> = [
	{
		name: "wide+touch+mobile host",
		capabilities: defaultHostCapabilities("mobile"),
		input: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
	},
	{
		name: "wide+touch+web host",
		capabilities: defaultHostCapabilities("web"),
		input: { touch: true, hover: false, pointer: "coarse" },
		layout: "wide",
	},
	{
		name: "compact+pointer+desktop host",
		capabilities: defaultHostCapabilities("desktop"),
		input: { touch: false, hover: true, pointer: "fine" },
		layout: "compact",
	},
	{
		name: "compact+pointer+web host",
		capabilities: defaultHostCapabilities("web"),
		input: { touch: false, hover: true, pointer: "fine" },
		layout: "compact",
	},
];

function secretWorkspaceState() {
	const workspace = {
		name: "personal",
		title: "Personal",
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	const first = {
		id: "c1",
		title: "Secret session",
		root: true,
		hidden: false,
		running: true,
		lastEntryId: "0",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
	return {
		workspace,
		workspaces: [workspace],
		conversations: [first],
		conversation: first,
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
		engines: [
			{
				name: "bwrap",
				default: true,
				isolated: true,
				installed: true,
				substitutes: true,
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
		sandbox: { engine: "bwrap", status: "ready", tools: true },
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

for (const scenario of secretAxisCases) {
	test(`secret request card works with ${scenario.name}`, async ({ page }) => {
		await installFakeGateway(page, {
			kind: "tauri",
			savedGateway,
			capabilities: scenario.capabilities,
			input: scenario.input,
			layout: scenario.layout,
			workspaceStates: { personal: secretWorkspaceState() },
			entries: {
				"personal/c1": [
					{ id: 1, kind: "acornd.message", model: [{ content: "Existing" }] },
				],
			},
			streamEvents: {
				"personal/c1": [
					{
						delayMs: 10,
						kind: "secret",
						data: {
							kind: "request",
							requestId: "s1",
							conversationId: "c1",
							name: "PORTAL_ID",
							description: "sign in to the portal",
							hosts: ["portal.example.org"],
							substitution: { headers: true, query: false, body: false },
							placeholder: "123456789",
							format: "9-digit ID number",
						},
					},
				],
			},
		});
		await openApp(page);
		expect(await hostState(page)).toEqual({
			capabilities: scenario.capabilities,
			layout: scenario.layout,
		});
		const dialog = page.getByTestId("secret-request-dialog");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("secret-request-sub-headers")).toBeChecked();
		await expect(dialog.getByTestId("secret-request-placeholder")).toHaveValue("123456789");
		await expect(dialog.getByTestId("secret-request-format")).toHaveValue("9-digit ID number");
		await expect(dialog.getByTestId("secret-request-destination")).toHaveText(
			"portal.example.org · headers",
		);
		await dialog.getByTestId("secret-request-value").fill("secret-value");
		await dialog.getByTestId("secret-request-sub-query").check();
		await expect(dialog.getByTestId("secret-query-body-warning")).toBeVisible();
		await expect(dialog.getByTestId("secret-request-destination")).toHaveText(
			"portal.example.org · headers, query",
		);
		await dialog.getByRole("button", { name: "Save secret" }).click();
		await expect(dialog).toHaveCount(0);
		await expect
			.poll(async () =>
				(await fakeGatewayCalls(page))
					.filter((call) => call.method === "answer_secret_request")
					.map((call) => call.args[0]),
			)
			.toEqual([
				{
					workspace: "personal",
					conversation: "c1",
					requestId: "s1",
					input: {
						value: "secret-value",
						description: "sign in to the portal",
						hosts: ["portal.example.org"],
						scope: "workspace",
						substitution: { headers: true, query: true, body: false },
						placeholder: "123456789",
						format: "9-digit ID number",
					},
				},
			]);
	});
}
