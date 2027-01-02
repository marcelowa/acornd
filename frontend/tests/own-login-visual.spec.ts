import { test, expect, type Page } from "@playwright/test";
import type { GatewayInfo } from "../src/bridge";
import { installFakeGateway, openApp, type FakeGatewayOptions } from "./journeys/fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

const fixedTime = new Date("2026-12-23T12:00:00Z");

const devices = [
	{
		id: "dev-desktop",
		client: "desktop",
		label: "This computer",
		created: "2026-12-01T10:00:00Z",
		last_seen: "2026-12-23T12:00:00Z",
		expires_at: "2027-06-21T12:00:00Z",
		current: true,
	},
	{
		id: "dev-phone",
		client: "mobile",
		label: "Phone",
		created: "2026-12-10T10:00:00Z",
		last_seen: "2026-12-22T12:00:00Z",
		expires_at: "2027-06-20T12:00:00Z",
		current: false,
	},
];

function makeState() {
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

function settingsOptions(options: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		kind: "tauri",
		savedGateway,
		providerState: makeState(),
		...options,
		session: {
			signedIn: true,
			setup: false,
			email: "marcelo@waisman.dev",
			devices,
			passkeysAvailable: true,
			...(options.session ?? {}),
		},
	};
}

async function settle(page: Page) {
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
}

async function openWideSettings(
	page: Page,
	theme: "dark" | "light",
	options: FakeGatewayOptions = {},
): Promise<void> {
	await page.setViewportSize({ width: 1200, height: 820 });
	await page.clock.setFixedTime(fixedTime);
	await installFakeGateway(page, settingsOptions(options));
	await openApp(page, `/?view=settings&theme=${theme}`);
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function openCompactSettings(
	page: Page,
	theme: "dark" | "light",
	options: FakeGatewayOptions = {},
): Promise<void> {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.clock.setFixedTime(fixedTime);
	await installFakeGateway(
		page,
		settingsOptions({
			layout: "compact",
			host: "mobile",
			...options,
		}),
	);
	await openApp(page, `/?view=settings&layout=compact&host=mobile&theme=${theme}`);
	await expect(page.getByTestId("settings")).toBeVisible();
}

for (const theme of ["dark", "light"] as const) {
	test(`sign-in gate, ${theme}`, async ({ page }) => {
		await page.clock.setFixedTime(fixedTime);
		await installFakeGateway(page, {
			kind: "web",
			layout: "wide",
			session: { setup: false, signedIn: false, passkeysAvailable: true },
		});
		await openApp(page, `/?theme=${theme}`);
		await expect(page.getByTestId("web-session-gate")).toBeVisible();
		await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-gate-${theme}.png`);
	});

	test(`step-up dialog, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme, {
			session: { stepUpRequired: true, passkeysAvailable: true },
		});
		await page.getByRole("button", { name: /^People/ }).click();
		await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
		await page.getByTestId("person-add").click();
		await page.getByTestId("person-email").fill("ana@example.com");
		await page.getByTestId("person-name").fill("Ana");
		await page.getByTestId("person-save").click();
		await expect(page.getByTestId("step-up-dialog")).toBeVisible();
		await expect(page.getByTestId("step-up-passkey")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-stepup-${theme}.png`);
	});

	test(`People link dialog, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme);
		await page.getByRole("button", { name: /^People/ }).click();
		await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
		await page.getByTestId("person-add").click();
		await page.getByTestId("person-email").fill("ana@example.com");
		await page.getByTestId("person-name").fill("Ana");
		await page.getByTestId("person-save").click();
		await expect(page.getByTestId("person-link-dialog")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-people-link-${theme}.png`);
	});

	test(`People empty state, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme, { slice8: { people: [] } });
		await page.getByRole("button", { name: /^People/ }).click();
		await expect(page.getByTestId("people-empty")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-people-empty-${theme}.png`);
	});

	test(`People list, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme);
		await page.getByRole("button", { name: /^People/ }).click();
		await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-people-${theme}.png`);
	});

	test(`People details, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme);
		await page.getByRole("button", { name: /^People/ }).click();
		await page.getByTestId("person-row-sofia@example.com").click();
		await expect(page.getByTestId("person-detail")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-person-${theme}.png`);
	});

	test(`Account with passkey card, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme);
		await page.getByRole("button", { name: "Account", exact: true }).click();
		await expect(page.getByTestId("account-passkeys-list")).toBeVisible();
		await expect(page.getByTestId("settings-session")).toContainText(
			"Signed in as marcelo@waisman.dev.",
		);
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-account-${theme}.png`);
	});

	test(`Devices pane, ${theme}`, async ({ page }) => {
		await openWideSettings(page, theme);
		await page.getByRole("button", { name: "Devices", exact: true }).click();
		await expect(page.getByTestId("device-row-dev-desktop")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-devices-${theme}.png`);
	});

	test(`compact sign-in gate, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.clock.setFixedTime(fixedTime);
		await installFakeGateway(page, {
			kind: "web",
			layout: "compact",
			host: "mobile",
			session: { setup: false, signedIn: false, passkeysAvailable: true },
		});
		await openApp(page, `/?theme=${theme}`);
		await expect(page.getByTestId("web-session-gate")).toBeVisible();
		await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-gate-${theme}.png`);
	});

	test(`compact step-up sheet, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme, {
			session: { stepUpRequired: true, passkeysAvailable: true },
		});
		await page.getByTestId("settings-pane-people").click();
		await expect(page.getByTestId("settings-people")).toBeVisible();
		await page.getByTestId("person-add").click();
		await page.getByTestId("person-email").fill("ana@example.com");
		await page.getByTestId("person-save").click();
		await expect(page.getByTestId("step-up-dialog")).toBeVisible();
		await expect(page.getByTestId("step-up-passkey")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-stepup-${theme}.png`);
	});

	test(`compact People link sheet, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme);
		await page.getByTestId("settings-pane-people").click();
		await expect(page.getByTestId("settings-people")).toBeVisible();
		await page.getByTestId("person-add").click();
		await page.getByTestId("person-email").fill("ana@example.com");
		await page.getByTestId("person-name").fill("Ana");
		await page.getByTestId("person-save").click();
		await expect(page.getByTestId("person-link-dialog")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-people-link-${theme}.png`);
	});

	test(`compact People empty state, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme, { slice8: { people: [] } });
		await page.getByTestId("settings-pane-people").click();
		await expect(page.getByTestId("people-empty")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-people-empty-${theme}.png`);
	});

	test(`compact People list, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme);
		await page.getByTestId("settings-pane-people").click();
		await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-people-${theme}.png`);
	});

	test(`compact People details, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme);
		await page.getByTestId("settings-pane-people").click();
		await page.getByTestId("person-row-sofia@example.com").click();
		await expect(page.getByTestId("person-detail")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-person-${theme}.png`);
	});

	test(`compact Account with passkey card, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme);
		await page.getByTestId("settings-pane-account").click();
		await expect(page.getByTestId("account-passkeys-list")).toBeVisible();
		await expect(page.getByTestId("settings-session")).toContainText(
			"Signed in as marcelo@waisman.dev.",
		);
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-account-${theme}.png`);
	});

	test(`compact Devices pane, ${theme}`, async ({ page }) => {
		await openCompactSettings(page, theme);
		await page.getByTestId("settings-pane-devices").click();
		await expect(page.getByTestId("device-row-dev-desktop")).toBeVisible();
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-devices-${theme}.png`);
	});

	test(`desktop handoff approval, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 1200, height: 820 });
		await page.clock.setFixedTime(fixedTime);
		await installFakeGateway(page, {
			kind: "web",
			layout: "wide",
			session: { setup: false, signedIn: true, passkeysAvailable: true },
			handoff: { label: "Studio Mac" },
		});
		await openApp(page, `/desktop/connect?theme=${theme}#request-123`);
		await expect(page.getByTestId("desktop-handoff-device")).toContainText("Studio Mac");
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-desktop-handoff-${theme}.png`);
	});

	test(`compact desktop handoff approval, ${theme}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.clock.setFixedTime(fixedTime);
		await installFakeGateway(page, {
			kind: "web",
			layout: "compact",
			host: "mobile",
			session: { setup: false, signedIn: true, passkeysAvailable: true },
			handoff: { label: "Studio Mac" },
		});
		await openApp(page, `/desktop/connect?theme=${theme}#request-123`);
		await expect(page.getByTestId("desktop-handoff-device")).toContainText("Studio Mac");
		await settle(page);
		await expect(page).toHaveScreenshot(`own-login-compact-desktop-handoff-${theme}.png`);
	});
}
