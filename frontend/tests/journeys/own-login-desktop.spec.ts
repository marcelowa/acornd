import { expect, test, type Page } from "@playwright/test";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

function workspaceState() {
	return {
		workspace: {
			name: "personal",
			title: "Personal",
			kind: "personal",
			personal: true,
			running: true,
			status: "ready",
			members: [],
		},
		workspaces: [],
		conversations: [],
		providers: [],
		admin: true,
		role: "owner",
		can: { makeRoom: true },
	};
}

async function openOnboardingPopup(page: Page) {
	await openApp(page);
	await expect(page.getByTestId("gateway-state")).toContainText("No gateway");
	const popupPromise = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Connect gateway…" }).click();
	const popup = await popupPromise;
	await popup.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(popup.getByRole("heading", { name: "Connect to an install" })).toBeVisible();
	return popup;
}

test("desktop onboarding signs in with email and password and keeps the token option", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "tauri",
		providerState: workspaceState(),
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
			password: "a long enough password",
		},
	});
	const popup = await openOnboardingPopup(page);
	await expect(popup.getByTestId("onboarding-email")).toBeVisible();
	await expect(popup.getByTestId("onboarding-password")).toBeVisible();
	await expect(popup.getByTestId("onboarding-connect-method-password")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(popup.getByTestId("onboarding-connect-method-token")).toBeVisible();
	await expect(popup.getByTestId("onboarding-connect-method-passkey")).toBeVisible();
	await expect(popup.getByTestId("onboarding-connect-method-passkey")).toContainText(
		"Passkey in browser",
	);

	await popup.getByLabel("Install address").fill("https://lab.example.ts.net");
	await popup.getByTestId("onboarding-email").fill("ada@example.com");
	await popup.getByTestId("onboarding-password").fill("wrong long password");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByTestId("onboarding-connect-error")).toContainText(
		"that email address and password do not match",
	);
	const failed = (await fakeGatewayCalls(popup)).filter(
		(call) => call.method === "connect_gateway_password",
	);
	expect(failed).toHaveLength(1);
	expect(failed[0]?.args[0]).toMatchObject({
		address: "https://lab.example.ts.net",
		email: "ada@example.com",
		password: "wrong long password",
	});

	await popup.getByTestId("onboarding-password").fill("a long enough password");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect.poll(() => popup.isClosed()).toBe(true);
	await expect(page.getByTestId("gateway-switcher")).toContainText("lab");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
});

test("desktop onboarding with password on a fresh install opens claim", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		providerState: workspaceState(),
		session: {
			setup: true,
			setupCode: "K7QM-2XPD",
			passkeysAvailable: false,
		},
	});
	const popup = await openOnboardingPopup(page);
	await popup.getByLabel("Install address").fill("https://fresh.example.ts.net");
	await popup.getByTestId("onboarding-email").fill("ada@example.com");
	await popup.getByTestId("onboarding-password").fill("fresh install password");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect(popup.getByRole("heading", { name: "Claim this install" })).toBeVisible();
	await expect(popup.getByTestId("onboarding-claim-code")).toHaveValue("");
	await popup.getByLabel("Setup code").fill("K7QM-2XPD");
	await popup.getByLabel("Admin email").fill("ada@example.com");
	await popup.getByLabel("Name").fill("Ada");
	await popup.getByLabel("Password").fill("fresh install password");
	await popup.getByTestId("onboarding-claim-submit").click();
	await expect(popup.getByRole("heading", { name: "Remote access" })).toBeVisible();
});

test("desktop Gateways window connects with email and password", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: defaultGateways,
		activeId: "coding",
		providerState: workspaceState(),
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
			password: "a long enough password",
		},
	});
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-method-password")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(page.getByTestId("gateway-connect-email")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-method-passkey")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-method-token")).toBeVisible();

	await page.getByLabel("Gateway name").fill("lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-email").fill("ada@example.com");
	await page.getByTestId("gateway-connect-password").fill("wrong long password");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"that email address and password do not match",
	);

	await page.getByTestId("gateway-connect-password").fill("a long enough password");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-row-lab")).toContainText("active");
	await expect(page.getByText("ada@example.com")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	const connects = calls.filter((call) => call.method === "connect_gateway_password");
	expect(connects).toHaveLength(2);
	expect(connects.at(-1)?.args[0]).toMatchObject({
		address: "https://lab.example.ts.net",
		email: "ada@example.com",
		password: "a long enough password",
		label: "lab",
	});
});

test("compact touch Gateways sheet connects with email and password", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "compact",
		host: "mobile",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		gateways: defaultGateways,
		activeId: "coding",
		providerState: workspaceState(),
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
			password: "a long enough password",
		},
	});
	await openApp(page, "/?view=gateways&layout=compact&host=mobile");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-sheet")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-email")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-method-passkey")).toBeVisible();
	const emailBox = await page.getByTestId("gateway-connect-email").boundingBox();
	expect(emailBox?.height ?? 0).toBeGreaterThanOrEqual(40);
	await page.getByLabel("Gateway name").fill("lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-email").fill("ada@example.com");
	await page.getByTestId("gateway-connect-password").fill("a long enough password");
	const submitBox = await page.getByTestId("gateway-connect-submit").boundingBox();
	expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(40);
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-row-lab")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-sheet")).toHaveCount(0);
});

test("wide touch Gateways connect form uses touch sizing", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 820 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "wide",
		host: "desktop",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		gateways: defaultGateways,
		activeId: "coding",
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
	});
	await openApp(page, "/?view=gateways");
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-email")).toBeVisible();
	const gatewayEmail = await page.getByTestId("gateway-connect-email").boundingBox();
	expect(gatewayEmail?.height ?? 0).toBeGreaterThanOrEqual(40);
	const gatewaySubmit = await page.getByTestId("gateway-connect-submit").boundingBox();
	expect(gatewaySubmit?.height ?? 0).toBeGreaterThanOrEqual(40);
});

test("wide touch onboarding connect form uses touch sizing", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 820 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "wide",
		host: "desktop",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
	});
	const popup = await openOnboardingPopup(page);
	const emailInput = popup.getByTestId("onboarding-email");
	await expect(emailInput).toBeVisible();
	const onboardingEmail = await emailInput.boundingBox();
	expect(onboardingEmail?.height ?? 0).toBeGreaterThanOrEqual(40);
	const onboardingSubmit = await popup.getByTestId("onboarding-connect-submit").boundingBox();
	expect(onboardingSubmit?.height ?? 0).toBeGreaterThanOrEqual(40);
});

test("desktop Gateways passkey in browser shows waiting, connects and opens the gateway URL", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: defaultGateways,
		activeId: "coding",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
		},
		handoff: { pendingPolls: 1, label: "Studio Mac" },
	});
	await openApp(page, "/?view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await page.getByTestId("connect-gateway").click();
	await page.getByTestId("gateway-connect-method-passkey").click();
	await expect(page.getByTestId("gateway-connect-submit")).toContainText("Continue in browser");
	await page.getByLabel("Gateway name").fill("Lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-passkey-waiting")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-submit")).toContainText("Waiting for browser");
	await expect(page.getByTestId("gateway-row-lab")).toContainText("active", {
		timeout: 8000,
	});
	await expect(page.getByText("marcelo@waisman.dev")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "passkey_handoff_begin")).toBe(true);
	const begin = calls.find((call) => call.method === "passkey_handoff_begin");
	expect(begin?.args[0]).toMatchObject({
		address: "https://lab.example.ts.net",
		label: "Lab",
	});
	const opened = calls.find((call) => call.method === "open_url");
	expect(opened?.args[0]).toEqual({
		url: "https://lab.example.ts.net/desktop/connect#handoff-1",
	});
	expect(
		calls.filter((call) => call.method === "passkey_handoff_poll").length,
	).toBeGreaterThanOrEqual(2);
});

test("desktop onboarding signs in with a passkey in the browser", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
		},
		handoff: { mode: "connected", label: "Laptop" },
	});
	const popup = await openOnboardingPopup(page);
	await popup.getByTestId("onboarding-connect-method-passkey").click();
	await expect(popup.getByTestId("onboarding-connect-submit")).toContainText(
		"Continue in browser",
	);
	await popup.getByLabel("Install address").fill("https://lab.example.ts.net");
	await popup.getByTestId("onboarding-connect-submit").click();
	await expect.poll(() => popup.isClosed()).toBe(true);
	await expect(page.getByTestId("gateway-switcher")).toContainText("lab");
	await expect(page.getByTestId("gateway-switcher")).toContainText("connected");
});

test("desktop passkey handoff cancel stops waiting and saves nothing", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: defaultGateways,
		activeId: "coding",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
		handoff: { pendingPolls: 20 },
	});
	await openApp(page, "/?view=gateways");
	await page.getByTestId("connect-gateway").click();
	await page.getByTestId("gateway-connect-method-passkey").click();
	await page.getByLabel("Gateway name").fill("Lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-passkey-waiting")).toBeVisible();
	await page.getByTestId("gateway-passkey-cancel").click();
	await expect(page.getByTestId("gateway-passkey-waiting")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-lab")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "passkey_handoff_cancel")).toBe(true);
});

test("desktop passkey handoff expiry and browser cancellation show errors and save nothing", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: defaultGateways,
		activeId: "coding",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
		handoff: {
			mode: "error",
			error: "this desktop sign-in expired or was cancelled: start again from the desktop app",
		},
	});
	await openApp(page, "/?view=gateways");
	await page.getByTestId("connect-gateway").click();
	await page.getByTestId("gateway-connect-method-passkey").click();
	await page.getByLabel("Gateway name").fill("Lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"expired or was cancelled",
	);
	await expect(page.getByTestId("gateway-row-lab")).toHaveCount(0);
	await expect(page.getByTestId("gateway-row-coding")).toContainText("active");
});

test("desktop passkey handoff cancellation outcome shows a local error", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: defaultGateways,
		activeId: "coding",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
		handoff: { mode: "cancelled" },
	});
	await openApp(page, "/?view=gateways");
	await page.getByTestId("connect-gateway").click();
	await page.getByTestId("gateway-connect-method-passkey").click();
	await page.getByLabel("Gateway name").fill("Lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-connect-error")).toContainText(
		"browser sign-in was cancelled",
	);
	await expect(page.getByTestId("gateway-row-lab")).toHaveCount(0);
});

test("compact touch Gateways passkey method works from the sheet", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "compact",
		host: "mobile",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		gateways: defaultGateways,
		activeId: "coding",
		addDelayMs: 10,
		providerState: workspaceState(),
		session: { setup: false, signedIn: false, passkeysAvailable: false },
		handoff: { mode: "connected", label: "Phone browser" },
	});
	await openApp(page, "/?view=gateways&layout=compact&host=mobile");
	await page.getByTestId("connect-gateway").click();
	await expect(page.getByTestId("gateway-connect-sheet")).toBeVisible();
	await page.getByTestId("gateway-connect-method-passkey").click();
	await expect(page.getByTestId("gateway-connect-submit")).toContainText("Continue in browser");
	await page.getByLabel("Gateway name").fill("Lab");
	await page.getByLabel("Gateway address").fill("https://lab.example.ts.net");
	const methodBox = await page.getByTestId("gateway-connect-method-passkey").boundingBox();
	expect(methodBox?.height ?? 0).toBeGreaterThanOrEqual(40);
	await page.getByTestId("gateway-connect-submit").click();
	await expect(page.getByTestId("gateway-row-lab")).toBeVisible();
	await expect(page.getByTestId("gateway-connect-sheet")).toHaveCount(0);
});
