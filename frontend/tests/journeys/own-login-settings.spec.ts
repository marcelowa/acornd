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

function tauriOptions(options: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		kind: "tauri",
		savedGateway,
		providerState: makeState(),
		...options,
		session: {
			signedIn: true,
			setup: false,
			email: "marcelo@waisman.dev",
			...(options.session ?? {}),
		},
	};
}

async function openSettings(page: Page, options: FakeGatewayOptions = {}) {
	await installFakeGateway(page, tauriOptions(options));
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function openWebSettings(page: Page, options: FakeGatewayOptions = {}) {
	await installFakeGateway(page, {
		kind: "web",
		layout: "wide",
		providerState: makeState(),
		...options,
		session: {
			signedIn: true,
			setup: false,
			email: "marcelo@waisman.dev",
			...(options.session ?? {}),
		},
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function openWidePane(page: Page, name: string) {
	await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
}

async function openCompactPane(
	page: Page,
	pane: string,
	options: FakeGatewayOptions = {},
): Promise<void> {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(
		page,
		tauriOptions({
			layout: "compact",
			host: "mobile",
			...options,
		}),
	);
	await openApp(page, "/?view=settings&layout=compact&host=mobile");
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.getByTestId(`settings-pane-${pane}`).click();
	await expect(page.getByTestId(`settings-${pane}`)).toBeVisible();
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

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("People marks a credentialless person and shows a one-time link with copy buttons", async ({
	page,
}) => {
	await openSettings(page);
	await openWidePane(page, "People");
	await expect(page.getByTestId("person-row-guest@example.com")).toContainText(
		"No credential — create a link",
	);
	await expect(page.getByTestId("person-credential-guest@example.com")).toBeVisible();
	await expect(page.getByTestId("person-credential-sofia@example.com")).toHaveCount(0);
	expect((await page.getByTestId("people-table").textContent()) ?? "").not.toContain("hash");

	await installClipboard(page);
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-name").fill("Ana");
	await page.getByTestId("person-save").click();
	const dialog = page.getByTestId("person-link-dialog");
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId("person-link-kind")).toHaveText("Invite link");
	await expect(page.getByTestId("person-link-url")).toContainText(/\/invite#[A-Z0-9]{16}$/);
	await expect(page.getByTestId("person-link-code")).toHaveText(
		/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/,
	);
	await expect(page.getByTestId("person-link-expires")).toContainText("Expires ");
	const url = (await page.getByTestId("person-link-url").textContent()) ?? "";
	const code = (await page.getByTestId("person-link-code").textContent()) ?? "";
	await page.getByTestId("person-link-copy-url").click();
	await expect(page.getByTestId("person-link-copy-url")).toHaveText("Copied");
	await page.getByTestId("person-link-copy-code").click();
	await expect(page.getByTestId("person-link-copy-code")).toHaveText("Copied");
	await expect.poll(async () => await copiedText(page)).toEqual([url, code]);

	await page.getByTestId("person-link-close").click();
	await expect(page.getByTestId("person-link-dialog")).toHaveCount(0);
	const body = (await page.locator("body").textContent()) ?? "";
	expect(body).not.toContain(url);
	expect(body).not.toContain(code);
	await expect(page.getByTestId("person-row-ana@example.com")).toContainText("invited");
	await expect(page.getByTestId("person-link-state-ana@example.com")).toContainText(
		"Invite link open",
	);
	const add = await callsWith(page, "add_person");
	expect(add.at(-1)?.args[0]).toEqual({
		body: { email: "ana@example.com", name: "Ana", can_create: true },
	});
});

test("People creates invite and reset links, ends sessions, revokes and restores", async ({
	page,
}) => {
	await openSettings(page);
	await openWidePane(page, "People");
	await expect(page.getByTestId("person-row-sofia@example.com")).toBeVisible();

	await page.getByTestId("person-invite-guest@example.com").click();
	await expect(page.getByTestId("person-link-kind")).toHaveText("Invite link");
	await expect(page.getByTestId("person-link-url")).toContainText(/\/invite#/);
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("person-link-dialog")).toHaveCount(0);
	await expect(page.getByTestId("person-link-state-guest@example.com")).toContainText(
		"Invite link open",
	);

	await page.getByTestId("person-reset-sofia@example.com").click();
	await expect(page.getByTestId("person-link-kind")).toHaveText("Reset link");
	await expect(page.getByTestId("person-link-url")).toContainText(/\/reset#/);
	await page.getByTestId("person-link-done").click();
	await expect(page.getByTestId("person-link-state-sofia@example.com")).toContainText(
		"Reset link open",
	);
	expect((await callsWith(page, "create_invite_link")).at(-1)?.args[0]).toEqual({
		email: "guest@example.com",
	});
	expect((await callsWith(page, "create_reset_link")).at(-1)?.args[0]).toEqual({
		email: "sofia@example.com",
	});

	await page.getByTestId("person-sessions-sofia@example.com").click();
	const sessionsDialog = page.getByTestId("person-sessions-dialog");
	await expect(sessionsDialog).toContainText("sofia@example.com");
	await page.getByTestId("person-sessions-cancel").click();
	await expect(sessionsDialog).toHaveCount(0);
	expect(await callsWith(page, "revoke_person_sessions")).toHaveLength(0);
	await page.getByTestId("person-sessions-sofia@example.com").click();
	await page.getByTestId("person-sessions-confirm-sofia@example.com").click();
	await expect.poll(async () => (await callsWith(page, "revoke_person_sessions")).length).toBe(1);
	await expect(page.getByTestId("person-sessions-dialog")).toHaveCount(0);

	await page.getByTestId("person-revoke-sofia@example.com").click();
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText("revoked");
	await expect(page.getByTestId("person-credential-sofia@example.com")).toHaveCount(0);
	await expect(page.getByTestId("person-reset-sofia@example.com")).toHaveCount(0);
	await expect(page.getByTestId("person-sessions-sofia@example.com")).toHaveCount(0);
	await page.getByTestId("person-restore-sofia@example.com").click();
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText("invited");
	await expect(page.getByTestId("person-credential-sofia@example.com")).toContainText(
		"No credential — create a link",
	);
	await expect(page.getByTestId("person-invite-sofia@example.com")).toBeVisible();
	expect((await callsWith(page, "revoke_person")).at(-1)?.args[0]).toEqual({
		email: "sofia@example.com",
	});
	expect((await callsWith(page, "restore_person")).at(-1)?.args[0]).toEqual({
		email: "sofia@example.com",
	});
});

test("People shows the empty install state", async ({ page }) => {
	await openSettings(page, { slice8: { people: [] } });
	await openWidePane(page, "People");
	await expect(page.getByTestId("people-empty")).toContainText(
		"acornd people claim you@example.com",
	);
});

test("People shows link and end-session refusals and keeps the row", async ({ page }) => {
	await openSettings(page, {
		slice8: {
			errors: {
				createResetLink: "gateway: no reset link for this person",
				revokePersonSessions: "gateway: sessions could not be ended",
			},
		},
	});
	await openWidePane(page, "People");
	await page.getByTestId("person-reset-sofia@example.com").click();
	await expect(page.getByTestId("people-action-error")).toContainText(
		"gateway: no reset link for this person",
	);
	await expect(page.getByTestId("person-link-dialog")).toHaveCount(0);
	await expect(page.getByTestId("person-row-sofia@example.com")).toBeVisible();

	await page.getByTestId("person-sessions-sofia@example.com").click();
	await expect(page.getByTestId("person-sessions-dialog")).toBeVisible();
	await page.getByTestId("person-sessions-confirm-sofia@example.com").click();
	await expect(page.getByTestId("person-sessions-error")).toContainText(
		"gateway: sessions could not be ended",
	);
	await expect(page.getByTestId("person-sessions-dialog")).toBeVisible();
});

test("compact People shows the credentialless marker and opens the link sheet", async ({
	page,
}) => {
	await openCompactPane(page, "people");
	await expect(page.getByTestId("person-row-guest@example.com")).toContainText(
		"No credential — create a link",
	);
	await installClipboard(page);
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-name").fill("Ana");
	await page.getByTestId("person-save").click();
	const dialog = page.getByTestId("person-link-dialog");
	await expect(dialog).toBeVisible();
	const box = await dialog.boundingBox();
	expect(box).not.toBeNull();
	if (box !== null) {
		expect(box.x).toBeLessThanOrEqual(1);
		expect(box.x + box.width).toBeGreaterThanOrEqual(389);
		expect(box.y + box.height).toBeGreaterThanOrEqual(840);
		expect(box.y + box.height).toBeLessThanOrEqual(845);
	}
	const url = (await page.getByTestId("person-link-url").textContent()) ?? "";
	await page.getByTestId("person-link-copy-url").click();
	await expect.poll(async () => await copiedText(page)).toEqual([url]);
	await page.getByTestId("person-link-done").click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId("person-row-ana@example.com")).toContainText("invited");
});

test("Account validates the password, saves a passphrase and shows the server refusal", async ({
	page,
}) => {
	await openSettings(page);
	await openWidePane(page, "Account");
	await expect(page.getByTestId("account-password-form")).toBeVisible();
	await expect(page.getByTestId("settings-session")).toContainText(
		"Signed in as marcelo@waisman.dev.",
	);

	await page.getByTestId("account-new-password").fill("short");
	await page.getByTestId("account-confirm-password").fill("short");
	await page.getByTestId("account-save").click();
	await expect(page.getByTestId("account-error")).toContainText(
		"password must be at least 12 characters",
	);
	expect(await callsWith(page, "change_password")).toHaveLength(0);

	await page.getByTestId("account-new-password").fill("a long enough password");
	await page.getByTestId("account-confirm-password").fill("a different long password");
	await page.getByTestId("account-save").click();
	await expect(page.getByTestId("account-error")).toContainText("the two passwords do not match");
	expect(await callsWith(page, "change_password")).toHaveLength(0);

	const chosen = "  a passphrase with spaces  ";
	await page.getByTestId("account-new-password").fill(chosen);
	await page.getByTestId("account-confirm-password").fill(chosen);
	await page.getByTestId("account-save").click();
	await expect(page.getByTestId("account-success")).toContainText("Password changed.");
	await expect(page.getByTestId("account-new-password")).toHaveValue("");
	await expect(page.getByTestId("account-confirm-password")).toHaveValue("");
	expect((await callsWith(page, "change_password")).at(-1)?.args[0]).toEqual({
		password: chosen,
	});

	await page.getByTestId("account-new-password").fill("password1234");
	await page.getByTestId("account-confirm-password").fill("password1234");
	await page.getByTestId("account-save").click();
	await expect(page.getByTestId("account-error")).toContainText(
		"choose a password that is not in the common-password list",
	);
	await expect(page.getByTestId("account-new-password")).toHaveValue("password1234");
	await expect(page.getByTestId("account-success")).toHaveCount(0);
});

test("Account lists, adds, renames and removes passkeys without key material", async ({ page }) => {
	await openSettings(page, { session: { passkeysAvailable: true } });
	await openWidePane(page, "Account");
	const table = page.getByTestId("account-passkeys-table");
	await expect(table).toBeVisible();
	await expect(table).toContainText("Laptop");
	await expect(table).toContainText("2026-12-01T10:00:00Z");
	await expect(table).toContainText("coding.tailed76ef.ts.net");
	const tableText = (await table.textContent()) ?? "";
	expect(tableText).not.toContain("credential");
	expect(tableText).not.toContain("public_key");
	expect(tableText).not.toContain("hash");

	await page.getByTestId("account-passkey-name-input").fill("Phone");
	await page.getByTestId("account-passkey-add").click();
	await expect(page.getByTestId("account-passkey-pk-2")).toContainText("Phone");
	await expect(page.getByTestId("account-passkey-success")).toContainText("Passkey added.");
	expect((await callsWith(page, "account_passkey_add")).at(-1)?.args[0]).toEqual({
		passkey_name: "Phone",
	});

	await page.getByTestId("account-passkey-rename-pk-2").click();
	const rename = page.getByTestId("account-passkey-rename-input-pk-2");
	await rename.fill("");
	await page.getByTestId("account-passkey-rename-save-pk-2").click();
	await expect(page.getByTestId("account-passkey-error")).toContainText("a passkey needs a name");
	await rename.fill("Travel phone");
	await page.getByTestId("account-passkey-rename-save-pk-2").click();
	await expect(page.getByTestId("account-passkey-name-pk-2")).toHaveText("Travel phone");
	await expect(page.getByTestId("account-passkey-success")).toContainText("Passkey renamed.");
	expect((await callsWith(page, "account_passkey_rename")).at(-1)?.args[0]).toEqual({
		id: "pk-2",
		name: "Travel phone",
	});

	await page.getByTestId("account-passkey-remove-pk-2").click();
	await expect(page.getByTestId("account-passkey-pk-2")).toHaveCount(0);
	await expect(page.getByTestId("account-passkey-success")).toContainText("Passkey removed.");
	await expect(page.getByTestId("account-passkey-pk-laptop")).toBeVisible();
	expect((await callsWith(page, "account_passkey_remove")).at(-1)?.args[0]).toEqual({
		id: "pk-2",
	});
});

test("Account shows an empty passkey list and can add a first passkey", async ({ page }) => {
	await openSettings(page, {
		session: { passkeysAvailable: true, passkeys: [] },
	});
	await openWidePane(page, "Account");
	await expect(page.getByTestId("account-passkeys-empty")).toContainText("No passkeys yet.");
	await page.getByTestId("account-passkey-name-input").fill("Laptop");
	await page.getByTestId("account-passkey-add").click();
	await expect(page.getByTestId("account-passkey-pk-1")).toContainText("Laptop");
});

test("Account shows the passkey removal refusal and keeps the row", async ({ page }) => {
	await openSettings(page, {
		session: {
			passkeysAvailable: true,
			errors: { removePasskey: "a person needs a password or a passkey" },
		},
	});
	await openWidePane(page, "Account");
	await expect(page.getByTestId("account-passkey-pk-laptop")).toBeVisible();
	await page.getByTestId("account-passkey-remove-pk-laptop").click();
	await expect(page.getByTestId("account-passkey-error")).toContainText(
		"a person needs a password or a passkey",
	);
	await expect(page.getByTestId("account-passkey-pk-laptop")).toBeVisible();
});

test("Account hides every passkey control when the desktop host cannot run WebAuthn", async ({
	page,
}) => {
	await openSettings(page);
	await openWidePane(page, "Account");
	await expect(page.getByTestId("account-password-form")).toBeVisible();
	await expect(page.getByTestId("account-passkeys")).toHaveCount(0);
	await expect(page.getByTestId("account-passkey-add")).toHaveCount(0);
	await expect(page.getByTestId("account-passkeys-unavailable")).toContainText("desktop app");
	await expect(page.getByTestId("account-passkeys-unavailable")).toContainText(
		"HTTPS or localhost",
	);
	await page.getByTestId("account-new-password").fill("a long enough password");
	await page.getByTestId("account-confirm-password").fill("a long enough password");
	await page.getByTestId("account-save").click();
	await expect(page.getByTestId("account-success")).toContainText("Password changed.");
});

test("Devices lists fields and current marker and confirms signing out another device", async ({
	page,
}) => {
	await openSettings(page, { session: { devices } });
	await openWidePane(page, "Devices");
	const table = page.getByTestId("devices-table");
	await expect(table).toBeVisible();
	await expect(page.locator(".devices-toolbar")).toContainText("2 devices");
	const current = page.getByTestId("device-row-dev-desktop");
	await expect(current).toContainText("This computer");
	await expect(current).toContainText("desktop");
	await expect(current).toContainText("current");
	await expect(current).toContainText("2026-12-23T12:00:00Z");
	await expect(current).toContainText("2027-06-21T12:00:00Z");
	const other = page.getByTestId("device-row-dev-phone");
	await expect(other).toContainText("Phone");
	await expect(other).toContainText("mobile");
	await expect(other).not.toContainText("current");
	expect((await table.textContent()) ?? "").not.toContain("hash");

	await page.getByTestId("device-sign-out-dev-phone").click();
	const dialog = page.getByTestId("device-confirm-dialog");
	await expect(dialog).toContainText("Sign out Phone?");
	await page.getByTestId("device-confirm-cancel").click();
	await expect(dialog).toHaveCount(0);
	expect(await callsWith(page, "revoke_session")).toHaveLength(0);

	await page.getByTestId("device-sign-out-dev-phone").click();
	await page.getByTestId("device-confirm-submit").click();
	await expect.poll(async () => (await callsWith(page, "revoke_session")).length).toBe(1);
	await expect(page.getByTestId("device-row-dev-phone")).toHaveCount(0);
	await expect(page.getByTestId("device-row-dev-desktop")).toBeVisible();
	await expect(page.getByTestId("settings")).toBeVisible();
	expect((await callsWith(page, "revoke_session")).at(-1)?.args[0]).toEqual({
		id: "dev-phone",
	});
});

test("Devices shows a revoke refusal and keeps the device row", async ({ page }) => {
	await openSettings(page, {
		session: {
			devices,
			errors: { revokeSession: "gateway: that session could not be ended" },
		},
	});
	await openWidePane(page, "Devices");
	await page.getByTestId("device-sign-out-dev-phone").click();
	await page.getByTestId("device-confirm-submit").click();
	await expect(page.getByTestId("device-confirm-error")).toContainText(
		"gateway: that session could not be ended",
	);
	await expect(page.getByTestId("device-row-dev-phone")).toBeVisible();
});

test("Devices signs out the current device and returns to the sign-in gate", async ({ page }) => {
	await openWebSettings(page, { session: { devices } });
	await openWidePane(page, "Devices");
	await expect(page.getByTestId("device-row-dev-desktop")).toContainText("current");
	await expect(page.getByTestId("device-row-dev-desktop")).toBeVisible();
	const other = page.getByTestId("device-sign-out-dev-phone");
	await expect(other).toBeVisible();
	await page.getByTestId("device-sign-out-dev-desktop").click();
	await expect(page.getByTestId("device-confirm-dialog")).toContainText(
		"Sign out This computer?",
	);
	await page.getByTestId("device-confirm-submit").click();
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.getByTestId("web-sign-in-email")).toBeVisible();
	expect((await callsWith(page, "revoke_session")).at(-1)?.args[0]).toEqual({
		id: "dev-desktop",
	});
});

test("Devices signs out all devices after confirmation and returns to the sign-in gate", async ({
	page,
}) => {
	await openWebSettings(page, { session: { devices } });
	await openWidePane(page, "Devices");
	await page.getByTestId("devices-sign-out-all").click();
	const dialog = page.getByTestId("device-confirm-dialog");
	await expect(dialog).toContainText("This browser will be signed out too.");
	await page.getByTestId("device-confirm-cancel").click();
	await expect(dialog).toHaveCount(0);
	expect(await callsWith(page, "sign_out_all")).toHaveLength(0);

	await page.getByTestId("devices-sign-out-all").click();
	await page.getByTestId("device-confirm-submit").click();
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.getByTestId("web-sign-in-email")).toBeVisible();
	expect(await callsWith(page, "sign_out_all")).toHaveLength(1);
});

test("step-up intercepts a sensitive People action and retries after a wrong and right password", async ({
	page,
}) => {
	await openSettings(page, {
		session: { signedIn: true, stepUpRequired: true, passkeysAvailable: false },
	});
	await openWidePane(page, "People");
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-name").fill("Ana");
	await page.getByTestId("person-save").click();
	const dialog = page.getByTestId("step-up-dialog");
	await expect(dialog).toBeVisible();
	await expect(page.getByTestId("step-up-password")).toBeFocused();
	await expect(page.getByTestId("step-up-passkey")).toHaveCount(0);
	expect(await callsWith(page, "add_person")).toHaveLength(1);

	await page.getByTestId("step-up-password").fill("wrong");
	await page.getByTestId("step-up-submit").click();
	await expect(page.getByTestId("step-up-error")).toContainText("that password was not right");
	await expect(dialog).toBeVisible();
	expect(await callsWith(page, "add_person")).toHaveLength(1);
	expect(await callsWith(page, "verify_session")).toHaveLength(1);

	await page.getByTestId("step-up-password").fill("right password");
	await page.getByTestId("step-up-submit").click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId("person-link-dialog")).toBeVisible();
	expect(await callsWith(page, "add_person")).toHaveLength(2);
	expect(await callsWith(page, "verify_session")).toHaveLength(2);
});

test("step-up closes on cancel and Escape without retrying the action", async ({ page }) => {
	await openSettings(page, {
		session: { signedIn: true, stepUpRequired: true },
	});
	await openWidePane(page, "People");
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-save").click();
	await expect(page.getByTestId("step-up-dialog")).toBeVisible();
	await page.getByTestId("step-up-cancel").click();
	await expect(page.getByTestId("step-up-dialog")).toHaveCount(0);
	await expect(page.getByTestId("people-action-error")).toContainText(
		"that action was cancelled",
	);
	await expect(page.getByTestId("person-row-ana@example.com")).toHaveCount(0);
	expect(await callsWith(page, "add_person")).toHaveLength(1);
	expect(await callsWith(page, "verify_session")).toHaveLength(0);

	await page.getByTestId("person-reset-sofia@example.com").click();
	await expect(page.getByTestId("step-up-dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("step-up-dialog")).toHaveCount(0);
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("person-link-dialog")).toHaveCount(0);
	await expect(page.getByTestId("people-action-error")).toContainText(
		"that action was cancelled",
	);
	expect(await callsWith(page, "create_reset_link")).toHaveLength(1);
});

test("step-up offers passkey verification and retries the action after it succeeds", async ({
	page,
}) => {
	await openSettings(page, {
		session: { signedIn: true, stepUpRequired: true, passkeysAvailable: true },
	});
	await openWidePane(page, "People");
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-name").fill("Ana");
	await page.getByTestId("person-save").click();
	await expect(page.getByTestId("step-up-dialog")).toBeVisible();
	await expect(page.getByTestId("step-up-password")).toBeVisible();
	await page.getByTestId("step-up-passkey").click();
	await expect(page.getByTestId("step-up-dialog")).toHaveCount(0);
	await expect(page.getByTestId("person-link-dialog")).toBeVisible();
	expect(await callsWith(page, "verify_session_passkey")).toHaveLength(1);
	expect(await callsWith(page, "verify_session")).toHaveLength(0);
	expect(await callsWith(page, "add_person")).toHaveLength(2);
});

test("step-up intercepts a sensitive Account passkey action and retries it", async ({ page }) => {
	await openSettings(page, {
		session: { signedIn: true, stepUpRequired: true, passkeysAvailable: true },
	});
	await openWidePane(page, "Account");
	await expect(page.getByTestId("account-passkeys-table")).toBeVisible();
	await page.getByTestId("account-passkey-name-input").fill("Desk key");
	await page.getByTestId("account-passkey-add").click();
	await expect(page.getByTestId("step-up-dialog")).toBeVisible();
	expect(await callsWith(page, "account_passkey_add")).toHaveLength(1);
	await page.getByTestId("step-up-password").fill("right password");
	await page.getByTestId("step-up-submit").click();
	await expect(page.getByTestId("step-up-dialog")).toHaveCount(0);
	await expect(page.getByTestId("account-passkey-pk-2")).toContainText("Desk key");
	expect(await callsWith(page, "account_passkey_add")).toHaveLength(2);
	expect(await callsWith(page, "verify_session")).toHaveLength(1);
});
