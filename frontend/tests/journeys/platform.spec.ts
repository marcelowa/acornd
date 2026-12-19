import { expect, test, type Page } from "@playwright/test";
import type { HostCapabilities, LayoutMode, LifecycleEvent } from "../../src/bridge";
import { defaultHostCapabilities } from "../../src/capabilities";
import { installFakeGateway, openApp } from "./fake-gateway";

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
