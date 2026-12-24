import { expect, test } from "@playwright/test";
import type { Gateway } from "../../src/bridge";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

test("connects a gateway, reports form errors, persists it and forgets it", async ({ page }) => {
	await installFakeGateway(page, { switchDelayMs: 120, addDelayMs: 60 });
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-connect-action").click();
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("gateway-form")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-email")).toBeVisible();
	await page.getByTestId("gateway-connect-method-token").click();

	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText("Address is required");
	await page.getByLabel("Gateway name").fill("lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"Token or setup code is required",
	);

	await page.getByLabel("Token or setup code").fill("wrong");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"that is not this install's token",
	);

	await page.getByLabel("Gateway address").fill("https://unreachable.example.ts.net");
	await page.getByLabel("Token or setup code").fill("good-token");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"No answer from this address",
	);

	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-row-lab")).toBeVisible();
	await expect(page.getByTestId("gateway-row-lab")).toContainText("active");

	const calls = await fakeGatewayCalls(page);
	const adds = calls.filter((call) => call.method === "gateways.add");
	expect(adds).toHaveLength(3);
	expect(adds.at(-1)?.args[0]).toMatchObject({
		name: "lab",
		address: "https://lab.example.ts.net",
		token: "good-token",
	});
	expect(calls.some((call) => call.method === "gateways.requestNew")).toBe(true);
	expect(calls.some((call) => call.method === "openWindow" && call.args[0] === "gateways")).toBe(
		true,
	);

	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("gateway-row-lab")).toContainText("active");
	await expect(page.getByText("https://lab.example.ts.net").first()).toBeVisible();

	await page.getByTestId("gateway-row-lab").click();
	await page.getByTestId("gateway-forget").click();
	await expect(page.getByTestId("gateway-row-lab")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
	const afterForget = await fakeGatewayCalls(page);
	expect(
		afterForget.some((call) => call.method === "gateways.forget" && call.args[0] === "lab"),
	).toBe(true);
});

test("switches gateways and shows offline and unauthorized states across reload", async ({
	page,
}) => {
	const gateways: Gateway[] = [
		...defaultGateways,
		{
			id: "locked",
			name: "locked",
			address: "https://locked.example.ts.net",
			state: "saved",
		},
	];
	await installFakeGateway(page, {
		gateways,
		outcomes: { home: "connected", studio: "offline", locked: "unauthorized" },
		snapshots: {
			home: {
				entries: [
					{
						id: 1,
						kind: "acornd.message",
						model: [{ content: "Home gateway transcript" }],
					},
				],
			},
		},
		switchDelayMs: 250,
	});
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	await page.getByTestId("gateway-switcher").click();
	await expect(page.getByTestId("gateway-option-studio")).toContainText("offline");
	await page.getByTestId("gateway-option-home").click();
	await expect(page.getByText("Connecting to home…")).toBeVisible();
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
	await expect(page.getByTestId("transcript")).toContainText("Home gateway transcript");

	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "gateways.switch" && call.args[0] === "home")).toBe(
		true,
	);
	expect(calls.some((call) => call.method === "snapshot")).toBe(true);

	await page.reload();
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("gateway-switcher")).toContainText("home");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
	await expect(page.getByTestId("transcript")).toContainText("Home gateway transcript");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-studio").click();
	await expect(page.getByText("No answer from http://100.83.134.125:7777")).toBeVisible();
	await expect(page.getByTestId("gateway-switcher")).toContainText("offline");

	await page.getByTestId("gateway-switcher").click();
	await page.getByTestId("gateway-option-locked").click();
	await expect(page.getByText("Token rejected")).toBeVisible();
	await expect(page.getByTestId("gateway-switcher")).toContainText("unauthorized");
});

test("switches and forgets gateways from the Gateways window", async ({ page }) => {
	await installFakeGateway(page, { switchDelayMs: 120 });
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.locator(".title")).toHaveText("Gateways");
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");

	await page.getByTestId("gateway-row-home").click();
	await expect(page.getByTestId("gateway-switch")).toBeVisible();
	await page.getByTestId("gateway-switch").click();
	await expect(page.getByTestId("gateway-row-home")).toContainText("active");
	await expect(page.getByText("marcelo@waisman.dev")).toBeVisible();

	await page.getByTestId("gateway-row-studio").click();
	await page.getByTestId("gateway-forget").click();
	await expect(page.getByTestId("gateway-row-studio")).toHaveCount(0);

	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "gateways.switch" && call.args[0] === "home")).toBe(
		true,
	);
	expect(
		calls.some((call) => call.method === "gateways.forget" && call.args[0] === "studio"),
	).toBe(true);
});
