import { expect, test } from "@playwright/test";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

test("mobile remote gateways flow changes the gateway origin without a token", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "web",
		host: "mobile",
		layout: "compact",
		gateways: defaultGateways,
		activeId: "coding",
		session: {
			signedIn: true,
			setup: false,
			owner: "marcelo@waisman.dev",
			email: "marcelo@waisman.dev",
		},
	});
	await openApp(page, "/gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("compact-gateway-chip")).toHaveCount(0);
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-sheet")).toBeVisible();
	await expect(page.getByLabel("Token or setup code")).toHaveCount(0);

	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText("Address is required");
	await page.getByLabel("Gateway address").fill("http://home.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"Gateway address must use https://",
	);
	await page.getByLabel("Gateway address").fill("https://home.example.ts.net/");
	await page.getByTestId("gateway-connect-submit").click();
	await expect
		.poll(async () => {
			const calls = await fakeGatewayCalls(page);
			return calls.filter((call) => call.method === "mobile_gateway_set").at(-1)?.args[0];
		})
		.toEqual({ address: "https://home.example.ts.net" });
	await expect(page.getByTestId("gateway-connect-sheet")).toHaveCount(0);
});
