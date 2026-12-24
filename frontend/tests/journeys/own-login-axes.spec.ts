import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import { installFakeGateway, openApp, type FakeGatewayOptions } from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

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

function baseOptions(options: FakeGatewayOptions = {}): FakeGatewayOptions {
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
			...(options.session ?? {}),
		},
	};
}

async function openCompactSettings(page: Page, options: FakeGatewayOptions = {}): Promise<void> {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, baseOptions({ layout: "compact", host: "mobile", ...options }));
	await openApp(page, "/?view=settings&layout=compact&host=mobile");
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function openCompactPane(
	page: Page,
	pane: string,
	options: FakeGatewayOptions = {},
): Promise<void> {
	await openCompactSettings(page, options);
	await page.getByTestId(`settings-pane-${pane}`).click();
	await expect(page.getByTestId(`settings-${pane}`)).toBeVisible();
}

async function backToSettingsList(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Back" }).click();
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function heightOf(page: Page, testId: string): Promise<number> {
	const box = await page.getByTestId(testId).boundingBox();
	return box?.height ?? 0;
}

test("wide touch settings uses touch targets for People, Account and Devices", async ({ page }) => {
	await installFakeGateway(
		page,
		baseOptions({
			layout: "wide",
			capabilities: { host: "desktop" },
			inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
			session: { passkeysAvailable: true },
		}),
	);
	await openApp(page, "/?view=settings");
	const settings = page.getByTestId("settings");
	await expect(settings).toHaveClass(/touch-targets/);

	await page.getByRole("button", { name: /^People/ }).click();
	await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
	expect(await heightOf(page, "person-add")).toBeGreaterThanOrEqual(40);
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-save").click();
	await expect(page.getByTestId("person-link-dialog")).toBeVisible();
	expect(await heightOf(page, "person-link-copy-url")).toBeGreaterThanOrEqual(40);
	expect(await heightOf(page, "person-link-copy-code")).toBeGreaterThanOrEqual(40);
	expect(await heightOf(page, "person-link-done")).toBeGreaterThanOrEqual(40);
	await page.getByTestId("person-link-done").click();

	await page.getByRole("button", { name: "Account", exact: true }).click();
	await expect(page.getByTestId("account-password-form")).toBeVisible();
	expect(await heightOf(page, "account-save")).toBeGreaterThanOrEqual(40);
	expect(await heightOf(page, "account-passkey-add")).toBeGreaterThanOrEqual(40);

	await page.getByRole("button", { name: "Devices", exact: true }).click();
	await expect(page.getByTestId("devices-table")).toBeVisible();
	expect(await heightOf(page, "devices-sign-out-all")).toBeGreaterThanOrEqual(40);
	expect(await heightOf(page, "device-sign-out-dev-phone")).toBeGreaterThanOrEqual(40);
});

test("compact pointer settings keeps compact layout without touch classes", async ({ page }) => {
	await openCompactPane(page, "people", {
		layout: "compact",
		host: "desktop",
		inputCapabilities: { touch: false, hover: true, pointer: "fine" },
		session: { stepUpRequired: true, passkeysAvailable: true },
	});
	await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
	await expect(page.locator(".touch-targets")).toHaveCount(0);
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-save").click();
	const dialog = page.getByTestId("step-up-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toHaveClass(/pdlg-sheet/);
	await expect(dialog).not.toHaveClass(/stepup-touch/);
	const box = await dialog.boundingBox();
	expect(box).not.toBeNull();
	if (box !== null) {
		expect(box.x).toBeLessThanOrEqual(1);
		expect(box.width).toBeGreaterThanOrEqual(389);
	}
	await page.getByTestId("step-up-cancel").click();
	await expect(dialog).toHaveCount(0);
	await backToSettingsList(page);
	await page.getByTestId("settings-pane-account").click();
	await expect(page.getByTestId("settings-account")).toBeVisible();
	await expect(page.getByTestId("account-password-form")).toBeVisible();
	await backToSettingsList(page);
	await page.getByTestId("settings-pane-devices").click();
	await expect(page.getByTestId("settings-devices")).toBeVisible();
	await expect(page.getByTestId("devices-table")).toBeVisible();
});

test("compact touch settings uses touch sizing for People, Account, Devices and step-up", async ({
	page,
}) => {
	await openCompactPane(page, "people", {
		session: { stepUpRequired: true, passkeysAvailable: true },
	});
	await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-save").click();
	const dialog = page.getByTestId("step-up-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog).toHaveClass(/pdlg-sheet/);
	await expect(dialog).toHaveClass(/stepup-touch/);
	expect(await heightOf(page, "step-up-password")).toBeGreaterThanOrEqual(44);
	expect(await heightOf(page, "step-up-passkey")).toBeGreaterThanOrEqual(44);
	expect(await heightOf(page, "step-up-cancel")).toBeGreaterThanOrEqual(44);
	expect(await heightOf(page, "step-up-submit")).toBeGreaterThanOrEqual(44);
	await page.getByTestId("step-up-cancel").click();
	await expect(dialog).toHaveCount(0);

	await backToSettingsList(page);
	await page.getByTestId("settings-pane-account").click();
	await expect(page.getByTestId("settings-account")).toBeVisible();
	await expect(page.getByTestId("account-password-form")).toBeVisible();
	await expect(page.getByTestId("account-passkeys-table")).toBeVisible();
	expect(await heightOf(page, "account-save")).toBeGreaterThanOrEqual(40);
	await backToSettingsList(page);
	await page.getByTestId("settings-pane-devices").click();
	await expect(page.getByTestId("settings-devices")).toBeVisible();
	await expect(page.getByTestId("devices-table")).toBeVisible();
	await expect(page.getByTestId("device-row-dev-desktop")).toContainText("current");
	expect(await heightOf(page, "devices-sign-out-all")).toBeGreaterThanOrEqual(40);
});

test("wide mobile host with mouse input still renders wide settings without touch targets", async ({
	page,
}) => {
	await installFakeGateway(page, {
		kind: "web",
		host: "mobile",
		layout: "wide",
		capabilities: { host: "mobile" },
		inputCapabilities: { touch: false, hover: true, pointer: "fine" },
		providerState: makeState(),
		session: {
			signedIn: true,
			setup: false,
			email: "marcelo@waisman.dev",
			devices,
			passkeysAvailable: true,
		},
	});
	await openApp(page, "/?view=settings");
	const settings = page.getByTestId("settings");
	await expect(settings).toBeVisible();
	await expect(settings).not.toHaveClass(/touch-targets/);
	await expect(page.locator(".compact")).toHaveCount(0);
	await page.getByRole("button", { name: /^People/ }).click();
	await expect(page.getByTestId("person-row-guest@example.com")).toBeVisible();
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-save").click();
	await expect(page.getByTestId("person-link-dialog")).toBeVisible();
	expect(await heightOf(page, "person-link-copy-url")).toBeLessThan(40);
	await page.getByTestId("person-link-done").click();
});
