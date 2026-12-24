import { expect, test, type Page } from "@playwright/test";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

function workspaceState() {
	const first = {
		id: "c1",
		title: "Own login session",
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "1",
		updatedAt: Date.now(),
		tokens: 0,
		cost: 0,
	};
	const workspace = {
		name: "personal",
		title: "Personal",
		kind: "personal",
		personal: true,
		running: true,
		status: "ready",
		members: [],
	};
	return {
		workspace,
		workspaces: [workspace],
		conversations: [first],
		conversation: first,
		providers: [],
		capabilities: { steer: true, subagents: false, sandbox: "" },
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
		agents: [
			{
				name: "general",
				description: "default",
				source: "built-in",
				layer: "global",
			},
		],
		subagent: false,
		admin: true,
		role: "owner",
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

function webOptions(options: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		kind: "web",
		layout: "wide",
		workspaceStates: { personal: workspaceState() },
		entries: {
			"personal/c1": [
				{
					id: 1,
					kind: "acornd.message",
					model: [{ content: "Signed in transcript" }],
				},
			],
		},
		...options,
		session: {
			setup: false,
			signedIn: false,
			...(options.session ?? {}),
		},
	};
}

async function openGate(page: Page, path: string, options: FakeGatewayOptions = {}): Promise<void> {
	await installFakeGateway(page, webOptions(options));
	await openApp(page, path);
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("applies the light theme choice on the sign-in gate", async ({ page }) => {
	await openGate(page, "/?theme=light", {
		session: { setup: false, signedIn: false, passkeysAvailable: false },
	});
	await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	expect(
		await page
			.locator("html")
			.evaluate((element) => getComputedStyle(element).getPropertyValue("--bg").trim()),
	).toBe("#f4f6f8");
});

test("signs in with email and password after a wrong password refusal", async ({ page }) => {
	await openGate(page, "/", {
		session: {
			password: "a long enough password",
			passkeysAvailable: false,
		},
	});
	await expect(page.getByTestId("web-sign-in-passkey")).toHaveCount(0);
	await expect(page.getByTestId("web-sign-in-secret")).toHaveCount(0);
	await page.getByTestId("web-sign-in-email").fill("ada@example.com");
	await page.getByTestId("web-sign-in-password").fill("another long password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("web-session-error")).toContainText(
		"that email address and password do not match",
	);
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.getByTestId("transcript")).toHaveCount(0);

	await page.getByTestId("web-sign-in-password").fill("a long enough password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	await expect(page.getByTestId("web-session-gate")).toHaveCount(0);
	const calls = await callsWith(page, "sign_in_password");
	expect(calls).toHaveLength(2);
	expect(calls.at(-1)?.args[0]).toEqual({
		email: "ada@example.com",
		password: "a long enough password",
	});
});

test("signs in with the install token as the fallback", async ({ page }) => {
	await openGate(page, "/", {
		session: { passkeysAvailable: false },
	});
	const toggle = page.getByTestId("web-sign-in-token-toggle");
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(page.getByTestId("web-sign-in-secret")).toHaveCount(0);
	await expect(page.getByTestId("web-sign-in-email")).toBeVisible();
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
	await page.getByTestId("web-sign-in-secret").fill("wrong");
	await page.getByTestId("web-sign-in-token-submit").click();
	await expect(page.getByTestId("web-session-error")).toContainText(
		"that is not this install's token",
	);
	await page.getByTestId("web-sign-in-secret").fill("install-token");
	await page.getByTestId("web-sign-in-token-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	const calls = await callsWith(page, "sign_in_token");
	expect(calls.map((call) => call.args[0])).toEqual([
		{ secret: "wrong" },
		{ secret: "install-token" },
	]);
});

test("claims a fresh install from a fragment link and lands on onboarding", async ({ page }) => {
	await openGate(page, "/setup#k7qm-2xpd", {
		session: {
			setup: true,
			setupCode: "K7QM-2XPD",
			passkeysAvailable: false,
		},
	});
	await expect(page.getByRole("heading", { name: "Claim this install" })).toBeVisible();
	await expect(page.getByTestId("web-claim-code")).toHaveValue("k7qm-2xpd");
	await expect(page.getByLabel(/address/i)).toHaveCount(0);

	await page.getByTestId("web-claim-code").fill("WRONG");
	await page.getByTestId("web-claim-email").fill("ada@example.com");
	await page.getByTestId("web-claim-name").fill("Ada");
	await page.getByTestId("web-claim-password").fill("a long enough password");
	await page.getByTestId("web-claim-submit").click();
	await expect(page.getByTestId("web-session-error")).toContainText("setup code");

	await page.getByTestId("web-claim-code").fill("k7qm-2xpd");
	await page.getByTestId("web-claim-submit").click();
	await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await expect(page.getByTestId("web-session-gate")).toHaveCount(0);
	expect(new URL(page.url()).hash).toBe("");
	expect(new URL(page.url()).search).toBe("");
	const calls = await callsWith(page, "claim_gateway");
	expect(calls).toHaveLength(2);
	expect(calls.at(-1)?.args[0]).toMatchObject({
		code: "k7qm-2xpd",
		email: "ada@example.com",
		name: "Ada",
		password: "a long enough password",
	});
});

test("accepts an invite from a fragment link with a password", async ({ page }) => {
	await openGate(page, "/invite#ABCDEFGH23456789", {
		session: {
			linkEmail: "invited@example.com",
			passkeysAvailable: false,
		},
	});
	await expect(page.getByRole("heading", { name: "Accept your invite" })).toBeVisible();
	await expect(page.getByTestId("web-invite-code")).toHaveValue("ABCDEFGH23456789");
	await page.getByTestId("web-invite-password").fill("a fresh long password");
	await page.getByTestId("web-invite-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	expect(new URL(page.url()).pathname).toBe("/");
	expect(new URL(page.url()).hash).toBe("");
	const calls = await callsWith(page, "redeem_link");
	expect(calls.at(-1)?.args[0]).toEqual({
		token: "ABCDEFGH23456789",
		password: "a fresh long password",
	});
});

test("resets a password from a typed code and enters the app", async ({ page }) => {
	await openGate(page, "/reset", {
		session: {
			linkEmail: "invited@example.com",
			passkeysAvailable: false,
		},
	});
	await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
	await page.getByTestId("web-reset-code").fill("JKMN-PRST-UVWX-YZ23");
	await page.getByTestId("web-reset-password").fill("a fresh long password");
	await page.getByTestId("web-reset-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	const calls = await callsWith(page, "redeem_link");
	expect(calls.at(-1)?.args[0]).toEqual({
		token: "JKMN-PRST-UVWX-YZ23",
		password: "a fresh long password",
	});
});

for (const scenario of [
	{
		page: "invite",
		heading: "Accept your invite",
		token: "ABCDEFGH23456789",
		password: "web-invite-password",
		submit: "web-invite-submit",
		error: "this link has expired: ask the admin for a new one",
	},
	{
		page: "reset",
		heading: "Reset your password",
		token: "JKMNPRSTUVWXYZ23",
		password: "web-reset-password",
		submit: "web-reset-submit",
		error: "this link is not valid: ask the admin for a new one",
	},
] as const) {
	test(`shows a refused ${scenario.page} link and keeps the form`, async ({ page }) => {
		await openGate(page, `/${scenario.page}#${scenario.token}`, {
			session: {
				linkError: scenario.error,
				passkeysAvailable: false,
			},
		});
		await expect(page.getByRole("heading", { name: scenario.heading })).toBeVisible();
		await page.getByTestId(scenario.password).fill("a fresh long password");
		await page.getByTestId(scenario.submit).click();
		await expect(page.getByTestId("web-session-error")).toContainText(scenario.error);
		await expect(page.getByTestId("web-session-gate")).toBeVisible();
		await expect(page.getByTestId("transcript")).toHaveCount(0);
	});
}

test("signs in with a passkey", async ({ page }) => {
	await openGate(page, "/", {
		session: { passkeysAvailable: true },
	});
	await expect(page.getByTestId("web-sign-in-password")).toBeVisible();
	await page.getByTestId("web-sign-in-passkey").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	expect(await callsWith(page, "sign_in_passkey")).toHaveLength(1);
});

test("claims an install with a passkey only and omits the password", async ({ page }) => {
	await openGate(page, "/setup#K7QM-2XPD", {
		session: {
			setup: true,
			passkeysAvailable: true,
		},
	});
	const checkbox = page.getByTestId("web-claim-passkey");
	await expect(checkbox).not.toBeChecked();
	await expect(page.getByTestId("web-claim-passkey-name")).toHaveCount(0);
	await expect(page.getByTestId("web-claim-submit")).toHaveText("Claim");
	await checkbox.check();
	await expect(page.getByTestId("web-claim-passkey-name")).toBeVisible();
	await expect(page.getByTestId("web-claim-submit")).toHaveText("Claim with passkey");
	await page.getByTestId("web-claim-email").fill("ada@example.com");
	await page.getByTestId("web-claim-name").fill("Ada");
	await page.getByTestId("web-claim-passkey-name").fill("This laptop");
	await page.getByTestId("web-claim-submit").click();
	await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
	const calls = await callsWith(page, "claim_gateway_passkey");
	expect(calls).toHaveLength(1);
	const body = calls[0]?.args[0];
	expect(body).toMatchObject({
		code: "K7QM-2XPD",
		email: "ada@example.com",
		name: "Ada",
		passkeyName: "This laptop",
	});
	expect(body).not.toHaveProperty("password");
});

test("accepts an invite with a password and a passkey", async ({ page }) => {
	await openGate(page, "/invite#ABCDEFGH23456789", {
		session: {
			linkEmail: "invited@example.com",
			passkeysAvailable: true,
		},
	});
	const checkbox = page.getByTestId("web-invite-passkey");
	await expect(checkbox).toBeVisible();
	await checkbox.check();
	await page.getByTestId("web-invite-passkey-name").fill("Phone");
	await page.getByTestId("web-invite-password").fill("a fresh long password");
	await expect(page.getByTestId("web-invite-submit")).toHaveText("Join with passkey");
	await page.getByTestId("web-invite-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	const calls = await callsWith(page, "redeem_link_passkey");
	expect(calls.at(-1)?.args[0]).toEqual({
		token: "ABCDEFGH23456789",
		password: "a fresh long password",
		passkeyName: "Phone",
	});
});

test("resets with a passkey only", async ({ page }) => {
	await openGate(page, "/reset#JKMNPRSTUVWXYZ23", {
		session: {
			linkEmail: "invited@example.com",
			passkeysAvailable: true,
		},
	});
	await page.getByTestId("web-reset-passkey").check();
	await page.getByTestId("web-reset-passkey-name").fill("Travel key");
	await expect(page.getByTestId("web-reset-submit")).toHaveText("Reset with passkey");
	await page.getByTestId("web-reset-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	const calls = await callsWith(page, "redeem_link_passkey");
	const body = calls.at(-1)?.args[0];
	expect(body).toEqual({
		token: "JKMNPRSTUVWXYZ23",
		passkeyName: "Travel key",
	});
	expect(body).not.toHaveProperty("password");
});

test("shows the session-ended state and keeps the sign-in form working", async ({ page }) => {
	await installFakeGateway(
		page,
		webOptions({
			session: {
				signedIn: true,
				email: "marcelo@waisman.dev",
				password: "a long enough password",
				passkeysAvailable: false,
			},
		}),
	);
	await openApp(page, "/");
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
	await page.evaluate(() => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { emitSessionLost: () => void };
			}
		).__ACORND_TEST_GATEWAY__;
		control?.emitSessionLost();
	});
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.getByTestId("web-session-error")).toContainText(
		"Your session ended. Sign in again.",
	);
	await page.getByTestId("web-sign-in-email").fill("marcelo@waisman.dev");
	await page.getByTestId("web-sign-in-password").fill("a long enough password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
});

test("hides passkey controls when the host cannot run WebAuthn", async ({ page }) => {
	await openGate(page, "/", {
		session: { passkeysAvailable: false },
	});
	await expect(page.getByTestId("web-sign-in-passkey")).toHaveCount(0);
	await expect(page.getByTestId("web-sign-in-password")).toBeVisible();
	await expect(page.getByTestId("web-sign-in-token-toggle")).toBeVisible();
	await page.getByTestId("web-sign-in-token-toggle").click();
	await page.getByTestId("web-sign-in-secret").fill("install-token");
	await page.getByTestId("web-sign-in-token-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Signed in transcript");
});

for (const gate of [
	{
		name: "claim",
		path: "/setup#K7QM-2XPD",
		session: { setup: true },
		passkey: "web-claim-passkey",
		password: "web-claim-password",
		submit: "web-claim-submit",
	},
	{
		name: "invite",
		path: "/invite#ABCDEFGH23456789",
		session: { setup: false },
		passkey: "web-invite-passkey",
		password: "web-invite-password",
		submit: "web-invite-submit",
	},
	{
		name: "reset",
		path: "/reset#JKMNPRSTUVWXYZ23",
		session: { setup: false },
		passkey: "web-reset-passkey",
		password: "web-reset-password",
		submit: "web-reset-submit",
	},
] as const) {
	test(`hides the ${gate.name} passkey option when WebAuthn is unavailable`, async ({ page }) => {
		await openGate(page, gate.path, {
			session: { ...gate.session, passkeysAvailable: false },
		});
		await expect(page.getByTestId(gate.passkey)).toHaveCount(0);
		await expect(page.getByTestId(gate.password)).toBeVisible();
		await expect(page.getByTestId(gate.submit)).toBeVisible();
	});
}

test("wide touch gate uses touch targets with wide layout", async ({ page }) => {
	await openGate(page, "/", {
		layout: "wide",
		capabilities: { host: "web" },
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		session: { passkeysAvailable: false },
	});
	const gate = page.getByTestId("web-session-gate");
	expect(await gate.evaluate((element) => element.closest(".compact") === null)).toBe(true);
	await expect(gate).toHaveClass(/touch-targets/);
	const submitBox = await page.getByTestId("web-sign-in-submit").boundingBox();
	expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(44);
	const emailBox = await page.getByTestId("web-sign-in-email").boundingBox();
	expect(emailBox?.height ?? 0).toBeGreaterThanOrEqual(44);
});

test("compact pointer gate keeps compact layout without touch targets", async ({ page }) => {
	await openGate(page, "/", {
		layout: "compact",
		host: "web",
		inputCapabilities: { touch: false, hover: true, pointer: "fine" },
		session: { passkeysAvailable: true },
	});
	const gate = page.getByTestId("web-session-gate");
	expect(
		await gate.evaluate((element) => element.closest(".compact.compact-onboarding") !== null),
	).toBe(true);
	await expect(gate).not.toHaveClass(/touch-targets/);
	await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
});

test("compact mobile touch gate uses touch targets and keeps passkey entry", async ({ page }) => {
	await openGate(page, "/", {
		layout: "compact",
		host: "mobile",
		inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		session: { passkeysAvailable: true },
	});
	const gate = page.getByTestId("web-session-gate");
	expect(
		await gate.evaluate((element) => element.closest(".compact.compact-onboarding") !== null),
	).toBe(true);
	await expect(gate).toHaveClass(/touch-targets/);
	await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
});
