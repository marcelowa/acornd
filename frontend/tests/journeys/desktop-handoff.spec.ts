import { expect, test } from "@playwright/test";
import { defaultGateways, fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

test("browser desktop handoff signs in with a passkey, approves and clears the fragment", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "web",
		gateways: defaultGateways,
		session: { setup: false, signedIn: false, passkeysAvailable: true },
		handoff: { label: "Studio Mac" },
	});
	await openApp(page, "/desktop/connect#request-123");
	await expect(
		page.getByRole("heading", { name: "Sign in to connect your desktop" }),
	).toBeVisible();
	await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
	await page.getByTestId("web-sign-in-passkey").click();
	await expect(page.getByTestId("desktop-handoff")).toBeVisible();
	await expect(page.getByTestId("desktop-handoff-gateway")).toContainText("127.0.0.1");
	await expect(page.getByTestId("desktop-handoff-device")).toContainText("Studio Mac");
	await expect(page.getByTestId("desktop-handoff-account")).toContainText("marcelo@waisman.dev");
	await page.getByTestId("desktop-handoff-approve").click();
	await expect(page.getByTestId("desktop-handoff-result")).toContainText("Approved");
	await expect(page.getByTestId("desktop-handoff-approve")).toHaveCount(0);
	expect(new URL(page.url()).hash).toBe("");
	const calls = await fakeGatewayCalls(page);
	const decision = calls.find((call) => call.method === "desktop_handoff_decision");
	expect(decision?.args[0]).toMatchObject({
		request_id: "request-123",
		decision: "approve",
	});
});

test("browser desktop handoff signs in with a password when passkeys are unavailable and cancels", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "web",
		gateways: defaultGateways,
		session: {
			setup: false,
			signedIn: false,
			passkeysAvailable: false,
			password: "a long enough password",
		},
		handoff: { label: "Office Mac" },
	});
	await openApp(page, "/desktop/connect#request-456");
	await expect(page.getByTestId("web-sign-in-passkey")).toHaveCount(0);
	await page.getByTestId("web-sign-in-email").fill("ada@example.com");
	await page.getByTestId("web-sign-in-password").fill("a long enough password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("desktop-handoff")).toBeVisible();
	await expect(page.getByTestId("desktop-handoff-device")).toContainText("Office Mac");
	await page.getByTestId("desktop-handoff-cancel").click();
	await expect(page.getByTestId("desktop-handoff-result")).toContainText("Cancelled");
	await expect(page.getByTestId("desktop-handoff-result")).toContainText(
		"No desktop session was created",
	);
	const calls = await fakeGatewayCalls(page);
	const decision = calls.find((call) => call.method === "desktop_handoff_decision");
	expect(decision?.args[0]).toMatchObject({
		request_id: "request-456",
		decision: "cancel",
	});
});

test("browser desktop handoff asks for step-up on a stale session before approving", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "web",
		gateways: defaultGateways,
		session: {
			setup: false,
			signedIn: true,
			stepUpRequired: true,
			passkeysAvailable: true,
			password: "a long enough password",
		},
		handoff: { label: "Lab Mac" },
	});
	await openApp(page, "/desktop/connect#request-789");
	await expect(page.getByTestId("desktop-handoff-device")).toContainText("Lab Mac");
	await page.getByTestId("desktop-handoff-approve").click();
	await expect(page.getByTestId("step-up-dialog")).toBeVisible();
	await page.getByTestId("step-up-password").fill("a long enough password");
	await page.getByTestId("step-up-submit").click();
	await expect(page.getByTestId("desktop-handoff-result")).toContainText("Approved");
});

test("browser desktop handoff shows missing-request and expiry errors", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "web",
		gateways: defaultGateways,
		session: { setup: false, signedIn: true, passkeysAvailable: true },
		handoff: {
			infoError:
				"this desktop sign-in expired or was cancelled: start again from the desktop app",
		},
	});
	await openApp(page, "/desktop/connect");
	await expect(page.getByTestId("desktop-handoff-error")).toContainText("missing its request");
	await page.goto("about:blank");
	await openApp(page, "/desktop/connect#request-expired");
	await expect(page.getByTestId("desktop-handoff-error")).toContainText(
		"expired or was cancelled",
	);
	await expect(page.getByTestId("desktop-handoff-approve")).toHaveCount(0);
});
