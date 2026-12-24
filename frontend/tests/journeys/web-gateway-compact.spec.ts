import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const gatewayUrl = process.env.ACORND_WEB_GATEWAY_URL;
const gatewayDir = process.env.ACORND_WEB_GATEWAY_DIR;
const compact = { width: 390, height: 844 };
const journeyEmail = "compact-journey@example.com";
const journeyName = "Compact Journey";

async function allowFaux(base: string, token: string): Promise<void> {
	const response = await fetch(`${base}/api/providers/allowlist`, {
		method: "PUT",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ provider: "faux", models: ["faux-1"] }),
	});
	expect(response.ok).toBe(true);
}

async function ready(page: Page): Promise<void> {
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
}

type EntryMode = "claim" | "sign-in";

async function enterCompact(page: Page, base: string, code: string): Promise<EntryMode> {
	await page.setViewportSize(compact);
	await page.goto(`${base}/setup#${code}`);
	await ready(page);
	await expect(page.getByTestId("web-session-gate")).toBeVisible({ timeout: 10_000 });
	await expect(page.getByLabel(/address/i)).toHaveCount(0);
	let mode: EntryMode = "sign-in";
	if ((await page.getByTestId("web-claim-code").count()) > 0) {
		mode = "claim";
		await expect(page.getByTestId("web-claim-code")).toHaveValue(code);
		await page.getByTestId("web-claim-email").fill(journeyEmail);
		await page.getByTestId("web-claim-name").fill(journeyName);
		await page.getByTestId("web-claim-password").fill("journey password");
		await page.getByTestId("web-claim-submit").click();
		await expect(page.getByTestId("web-session-gate")).toHaveCount(0, { timeout: 20_000 });
		await page.goto(`${base}/`);
		await ready(page);
	} else {
		await page.getByTestId("web-sign-in-email").fill(journeyEmail);
		await page.getByTestId("web-sign-in-password").fill("journey password");
		await page.getByTestId("web-sign-in-submit").click();
	}
	await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 20_000 });
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	return mode;
}

async function sendIdle(page: Page, text: string): Promise<void> {
	const input = page.getByTestId("composer-input");
	await expect(page.getByTestId("send")).toBeVisible({ timeout: 15_000 });
	await input.fill(text);
	await page.getByTestId("send").click();
	await expect(input).toHaveValue("");
}

async function openSettingsPane(
	page: Page,
	pane: string,
	check: () => Promise<void>,
): Promise<void> {
	await page.getByTestId(`settings-pane-${pane}`).click();
	await expect(page.getByTestId(`settings-${pane}`)).toBeVisible({ timeout: 15_000 });
	await check();
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.getByTestId("settings")).toBeVisible({ timeout: 10_000 });
}

test.describe("compact web host against a real gateway", () => {
	test.skip(
		gatewayUrl === undefined || gatewayDir === undefined,
		"set ACORND_WEB_GATEWAY_URL and ACORND_WEB_GATEWAY_DIR to run against a real gateway",
	);

	test("claims or signs in, chats with queue and steer, uploads, lists sessions and uses compact sheets", async ({
		page,
	}) => {
		const base = gatewayUrl ?? "";
		const dir = gatewayDir ?? "";
		const token = readFileSync(join(dir, "token"), "utf8").trim();
		const code = readFileSync(join(dir, "setup-code"), "utf8").trim();
		await allowFaux(base, token);

		await enterCompact(page, base, code);

		await sendIdle(page, "hello from the compact journey");
		await expect(page.getByTestId("transcript")).toContainText(
			"You said: hello from the compact journey",
			{ timeout: 20_000 },
		);
		await expect(page.getByTestId("send")).toBeVisible({ timeout: 20_000 });

		const input = page.getByTestId("composer-input");
		await input.fill("visual form checklist");
		await page.getByTestId("send").click();
		await expect(page.getByTestId("composer-stop")).toBeVisible({ timeout: 5_000 });
		await expect(page.getByTestId("transcript")).toContainText("visual form checklist");

		const queuedResponse = page.waitForResponse(
			(response) =>
				response.request().method() === "POST" &&
				response.url().endsWith("/messages") &&
				(response.request().postData() ?? "").includes('"whenBusy":"followUp"'),
		);
		await input.fill("queued compact message");
		await page.getByTestId("queue-send").click();
		await expect(input).toHaveValue("");
		expect((await queuedResponse).ok()).toBe(true);

		const steerResponse = page.waitForResponse(
			(response) =>
				response.request().method() === "POST" &&
				response.url().endsWith("/messages") &&
				(response.request().postData() ?? "").includes('"whenBusy":"steer"'),
		);
		await input.fill("steer compact message");
		await page.getByTestId("steer-send").click();
		await expect(input).toHaveValue("");
		expect((await steerResponse).ok()).toBe(true);
		await expect(page.getByTestId("queued-rows")).toContainText("queued compact message");
		await expect(page.getByTestId("queued-rows")).toContainText("steer compact message");

		await page.getByTestId("composer-stop").click();
		await expect(page.getByTestId("send")).toBeVisible({ timeout: 10_000 });
		await expect(page.getByTestId("queued-rows")).toHaveCount(0, { timeout: 10_000 });

		await page.getByTestId("attach-input").setInputFiles({
			name: "compact-note.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("hello from the compact browser"),
		});
		const chip = page.locator(".att").filter({ hasText: "compact-note.txt" });
		await expect(chip).toBeVisible();
		await expect(chip).not.toContainText("uploading", { timeout: 10_000 });
		await sendIdle(page, "attachment from the compact journey");
		await expect(page.getByTestId("transcript")).toContainText(
			"You said: attachment from the compact journey",
			{ timeout: 20_000 },
		);
		await expect(chip).toHaveCount(0);
		await expect(page.getByTestId("send")).toBeVisible({ timeout: 20_000 });

		await page.getByTestId("compact-sessions").click();
		await expect(page.getByTestId("compact-sessions")).toBeVisible();
		await expect(page.getByTestId("compact-gateway-chip")).toHaveCount(0);
		const search = page.getByLabel("Search sessions");
		await search.fill("hello from the compact journey");
		const rows = page.locator('[data-testid^="conversation-"]');
		await expect(rows.first()).toContainText("hello from the compact journey");
		await search.fill("");
		await page.getByTestId("hidden-filter").click();
		await expect(page.getByTestId("empty-hidden")).toContainText("No hidden sessions");
		await page.getByTestId("hidden-filter").click();
		await page.getByTestId("compact-workspace-switcher").click();
		await expect(page.getByTestId("workspace-sheet")).toContainText("personal");
		await expect(page.getByTestId("workspace-sheet-gateway")).toContainText("coding");
		await expect(page.getByTestId("workspace-switch-gateway")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("workspace-sheet")).toHaveCount(0);
		await rows.first().click();
		await expect(page.getByTestId("composer-input")).toBeVisible();

		await page.getByTestId("compact-session-menu").click();
		const menu = page.getByTestId("session-menu-sheet");
		await expect(menu).toBeVisible();
		await menu.getByRole("menuitem", { name: "Rename" }).click();
		await expect(page.getByTestId("rename-sheet")).toBeVisible();
		await page.getByTestId("rename-input").fill("Compact real session");
		await page.getByTestId("rename-save").click();
		await expect(page.locator(".mtitle")).toHaveText("Compact real session", {
			timeout: 15_000,
		});

		await page.getByTestId("compact-session-menu").click();
		await page
			.getByTestId("session-menu-sheet")
			.getByRole("menuitem", { name: "Compact…" })
			.click();
		await expect(page.getByTestId("compact-sheet")).toBeVisible();
		await expect(page.getByTestId("compact-sheet")).toContainText("entries", {
			timeout: 10_000,
		});
		await page.getByTestId("compact-cancel").click();
		await expect(page.getByTestId("compact-sheet")).toHaveCount(0);

		await page.getByTestId("inspector-toggle").click();
		await expect(page.getByTestId("inspector-sheet")).toBeVisible();
		await expect(page.getByTestId("inspector")).toContainText("Usage");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("inspector-sheet")).toHaveCount(0);

		const modelUpdate = page.waitForResponse(
			(response) =>
				response.request().method() === "POST" && response.url().endsWith("/agent"),
		);
		await page.getByTestId("composer-summary-chip").click();
		await expect(page.getByTestId("composer-sheet")).toBeVisible();
		await expect(page.getByTestId("model-option-faux-1")).toBeVisible();
		await page.getByTestId("model-option-faux-1").click();
		expect((await modelUpdate).ok()).toBe(true);
		await expect(page.getByTestId("composer-summary-chip")).toContainText("faux-1");
		await expect(page.getByTestId("effort-off")).toBeVisible();
		await page.getByTestId("effort-off").click();
		await expect(page.getByTestId("composer-summary-chip")).toContainText("off");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("composer-sheet")).toHaveCount(0);
	});

	test("covers workspaces, the support bundle, settings panes, sign-out, runs, gateways and onboarding", async ({
		page,
	}) => {
		const base = gatewayUrl ?? "";
		const dir = gatewayDir ?? "";
		const token = readFileSync(join(dir, "token"), "utf8").trim();
		const code = readFileSync(join(dir, "setup-code"), "utf8").trim();
		await allowFaux(base, token);
		await enterCompact(page, base, code);

		await page.goto(`${base}/workspaces`);
		await ready(page);
		await expect(page.getByTestId("workspaces")).toBeVisible();
		await page.getByTestId("workspace-row-personal").click();
		await expect(page.getByTestId("workspace-detail")).toBeVisible();
		await expect(page.getByTestId("workspace-title")).toHaveValue("personal");
		await page.getByTestId("workspace-support-preview").click();
		await expect(page.getByTestId("workspace-support-panel")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("workspace-support-panel")).toContainText(
			"workspace/state.json",
		);
		const downloadPromise = page.waitForEvent("download");
		await page.getByTestId("workspace-support-share").click();
		const download = await downloadPromise;
		expect(download.suggestedFilename()).toMatch(/^acornd-support-personal-.*\.tar\.gz$/);
		await expect(page.getByTestId("workspace-support-sheet-path")).toContainText("Downloaded");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("workspace-support-panel")).toHaveCount(0);

		await page.goto(`${base}/settings`);
		await ready(page);
		await expect(page.getByTestId("settings")).toBeVisible();
		await openSettingsPane(page, "defaults", async () => {
			await expect(page.getByTestId("defaults-effective-model")).toContainText(
				"faux / faux-1",
				{ timeout: 15_000 },
			);
		});
		await openSettingsPane(page, "models", async () => {
			await expect(page.getByTestId("provider-select-faux")).toBeVisible({
				timeout: 15_000,
			});
			await expect(page.getByText("Faux Model").first()).toBeVisible();
		});
		await openSettingsPane(page, "agents", async () => {
			await expect(page.getByTestId("agent-row-general")).toBeVisible({
				timeout: 15_000,
			});
			await expect(page.getByTestId("agent-detail")).toContainText("General assistant");
		});
		await openSettingsPane(page, "secrets", async () => {
			await expect(page.getByTestId("secret-add")).toBeVisible({ timeout: 15_000 });
		});
		await openSettingsPane(page, "people", async () => {
			await expect(page.getByText(journeyEmail).first()).toBeVisible({
				timeout: 15_000,
			});
		});
		await openSettingsPane(page, "remote", async () => {
			await expect(page.getByTestId("remote-status")).toBeVisible({ timeout: 15_000 });
		});
		await openSettingsPane(page, "updates", async () => {
			await expect(page.getByTestId("update-status")).toBeVisible({ timeout: 15_000 });
		});

		await page.getByTestId("web-sign-out").click();
		await expect(page.getByTestId("web-sign-in-email")).toBeVisible({ timeout: 10_000 });
		await page.getByTestId("web-sign-in-email").fill(journeyEmail);
		await page.getByTestId("web-sign-in-password").fill("journey password");
		await page.getByTestId("web-sign-in-submit").click();
		await expect(page.getByTestId("settings")).toBeVisible({ timeout: 15_000 });

		await page.goto(`${base}/runs`);
		await ready(page);
		const runsResponse = page.waitForResponse((response) =>
			response.url().endsWith("/api/runs"),
		);
		await page.getByTestId("runs-refresh").click();
		expect((await runsResponse).status()).toBe(200);
		await expect(page.getByTestId("runs")).toBeVisible();
		await expect(page.getByText("Loading runs…")).toHaveCount(0, { timeout: 10_000 });
		const runCards = page.locator('[data-testid^="run-"]');
		if ((await runCards.count()) === 0) {
			await expect(page.getByText("No runs running")).toBeVisible();
		} else {
			await expect(runCards.first()).toContainText("personal");
		}

		await page.goto(`${base}/gateways`);
		await ready(page);
		await expect(page.getByTestId("gateways")).toBeVisible();
		await expect(page.getByTestId("gateway-row-web")).toBeVisible();
		await expect(page.getByTestId("gateway-detail-address")).toContainText(base);
		await expect(page.getByTestId("connect-gateway")).toHaveCount(0);
		await expect(page.getByTestId("gateway-form")).toHaveCount(0);

		await page.goto(`${base}/setup`);
		await ready(page);
		await expect(page.getByTestId("compact-onboarding")).toBeVisible();
		await expect(page.getByLabel(/address/i)).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible({
			timeout: 15_000,
		});
		await page.getByRole("button", { name: "Skip" }).first().click();
		await expect(page.getByRole("heading", { name: "Connect a provider" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByText("faux").first()).toBeVisible();
		await page.getByTestId("onboarding-provider-continue").click();
		await expect(page.getByRole("heading", { name: "Allow models" })).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("onboarding-allow-faux-faux-1")).toHaveAttribute(
			"aria-pressed",
			"true",
			{ timeout: 15_000 },
		);
		await page.getByTestId("onboarding-models-done").click();
		await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 20_000 });
		await expect(page.getByTestId("compact-shell")).toBeVisible();
	});
});
