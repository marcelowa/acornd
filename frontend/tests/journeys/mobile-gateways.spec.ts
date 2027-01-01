import { expect, test } from "@playwright/test";
import { defaultGateways, installFakeGateway, openApp } from "./fake-gateway";
import { appCalls, HOME, LAB, openMobileApp, pressBack } from "./mobile-app";

test("the app's gateway list switches, stays put when nothing answers and keeps its layout", async ({
	page,
	baseURL,
}) => {
	await openMobileApp(page, baseURL!, { down: [LAB] });
	const home = page.getByTestId("saved-gateway-acorn.example.ts.net");
	const lab = page.getByTestId("saved-gateway-lab.example.ts.net");
	await expect(home).toContainText("connected");
	await expect(lab).toContainText("offline · lab.example.ts.net");

	await lab.click();
	await expect(page.getByTestId("gateway-switch-error")).toContainText(
		"No answer from lab.example.ts.net",
	);
	expect(await appCalls(page, "mobile_gateway_set")).toEqual([]);

	for (const target of [home, page.getByTestId("edit-gateway-lab.example.ts.net")]) {
		const box = await target.boundingBox();
		expect(box!.height).toBeGreaterThanOrEqual(40);
		expect(box!.x + box!.width).toBeLessThanOrEqual(390);
	}
});

test("the app switches to a gateway that answers", async ({ page, baseURL }) => {
	await openMobileApp(page, baseURL!);
	await page.getByTestId("saved-gateway-lab.example.ts.net").click();
	await expect
		.poll(() => appCalls(page, "mobile_gateway_set"))
		.toEqual([{ address: LAB, name: "" }]);
});

test("native back closes the sheet, then the details, then the list", async ({ page, baseURL }) => {
	await openMobileApp(page, baseURL!, { from: `${HOME}/settings` });
	await page.getByTestId("edit-gateway-lab.example.ts.net").click();
	await page.getByTestId("gateway-forget").click();
	await expect(page.getByTestId("gateway-forget-sheet")).toContainText("Forget lab?");

	await pressBack(page);
	await expect(page.getByTestId("gateway-forget-sheet")).toHaveCount(0);
	await expect(page.getByTestId("gateway-detail")).toBeVisible();
	await pressBack(page);
	await expect(page.getByTestId("gateway-detail")).toHaveCount(0);
	await pressBack(page);
	// Back to the screen of the gateway page the list was opened from.
	await page.waitForURL(`${HOME}/settings`);
});

test("Back on the list returns to Settings without a connecting screen", async ({
	page,
	baseURL,
}) => {
	await openMobileApp(page, baseURL!, { from: `${HOME}/settings` });
	await expect(page.getByTestId("saved-gateway-acorn.example.ts.net")).toContainText("connected");
	// Any probe from here on hangs, so a Back that waits for one never arrives.
	await page.evaluate(() => {
		window.fetch = () => new Promise<Response>(() => {});
	});
	await page.getByRole("button", { name: "Back" }).click();
	await page.waitForURL(`${HOME}/settings`);
});

test("a gateway page opens the app's list from the header chip and from Settings", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "web",
		host: "mobile",
		layout: "compact",
		gateways: defaultGateways,
		activeId: "coding",
		session: { signedIn: true, setup: false, email: "marcelo@waisman.dev" },
	});
	await page.addInitScript(() => {
		const app = window as unknown as {
			__ACORND_TEST_BRIDGE__: { gateways: { openList?: () => Promise<void> } };
			__LIST_OPENED__: number;
		};
		app.__LIST_OPENED__ = 0;
		app.__ACORND_TEST_BRIDGE__.gateways.openList = async () => {
			app.__LIST_OPENED__ += 1;
		};
	});
	await openApp(page, "/");
	const opened = () =>
		page.evaluate(() => (window as unknown as { __LIST_OPENED__: number }).__LIST_OPENED__);

	await page.getByTestId("compact-sessions").click();
	await page.getByTestId("compact-gateway-chip").click();
	await expect.poll(opened).toBe(1);
	// The app takes over the webview, so the page neither moves nor adds history.
	await expect(page.getByTestId("gateways")).toHaveCount(0);

	await page.getByTestId("settings-open").click();
	await page.getByTestId("settings-gateways").click();
	await expect.poll(opened).toBe(2);
	await expect(page.getByTestId("settings")).toBeVisible();
});

test("a long gateway address leaves the workspace name in the header", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const long = "https://a-very-long-gateway-name.example.ts.net";
	await installFakeGateway(page, {
		kind: "tauri",
		host: "mobile",
		layout: "compact",
		gateways: [
			{
				id: "long",
				name: "a-very-long-gateway-name.example.ts.net",
				address: long,
				state: "connected",
			},
		],
		activeId: "long",
	});
	await openApp(page, "/");
	await page.getByTestId("compact-sessions").click();
	// The text against its box: an ellipsis appears for a fraction of a pixel, which the rounded
	// scrollWidth does not show.
	const cut = (element: Element): boolean => {
		const text = document.createRange();
		text.selectNodeContents(element);
		return text.getBoundingClientRect().width > element.getBoundingClientRect().width;
	};
	const name = page.getByTestId("compact-workspace-switcher").locator("span:not(.mav):not(.tri)");
	const address = page.getByTestId("compact-gateway-chip").locator("span:not(.dot):not(.tri)");
	expect(await name.evaluate(cut)).toBe(false);
	expect(await address.evaluate(cut)).toBe(true);
	const settings = await page.getByTestId("settings-open").boundingBox();
	expect(settings!.x + settings!.width).toBeLessThanOrEqual(390);
});
