import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const gatewayUrl = process.env.ACORND_WEB_GATEWAY_URL;
const gatewayDir = process.env.ACORND_WEB_GATEWAY_DIR;

async function submitComposer(page: Page, text: string): Promise<void> {
	const input = page.getByTestId("composer-input");
	await input.fill(text);
	const queue = page.getByTestId("queue-send");
	const steer = page.getByTestId("steer-send");
	if (await queue.isVisible()) {
		await queue.click();
	} else if (await steer.isVisible()) {
		await steer.click();
	} else {
		await page.getByTestId("send").click();
	}
	await expect(input).toHaveValue("");
}

test.describe("web host against a real gateway", () => {
	test.skip(
		gatewayUrl === undefined || gatewayDir === undefined,
		"set ACORND_WEB_GATEWAY_URL and ACORND_WEB_GATEWAY_DIR to run against a real gateway",
	);

	test("claims, signs in, streams, sends, pages, uploads, downloads, settings and runs", async ({
		page,
	}) => {
		const base = gatewayUrl ?? "";
		const dir = gatewayDir ?? "";
		const token = readFileSync(join(dir, "token"), "utf8").trim();
		const code = readFileSync(join(dir, "setup-code"), "utf8").trim();
		const allow = await fetch(`${base}/api/providers/allowlist`, {
			method: "PUT",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ provider: "faux", models: ["faux-1"] }),
		});
		expect(allow.ok).toBe(true);

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`${base}/setup#${code}`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("web-claim-code")).toHaveValue(code);
		await expect(page.getByLabel(/address/i)).toHaveCount(0);
		await page.getByTestId("web-claim-email").fill("web-journey@example.com");
		await page.getByTestId("web-claim-name").fill("Web Journey");
		await page.getByTestId("web-claim-password").fill("web journey password");
		await page.getByTestId("web-claim-submit").click();
		await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible({
			timeout: 20_000,
		});
		await page.goto(`${base}/`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 20_000 });
		await expect(page.getByTestId("gateway-switcher")).toBeDisabled();

		await submitComposer(page, "hello from the web journey");
		await expect(page.getByTestId("transcript")).toContainText(
			"You said: hello from the web journey",
			{ timeout: 20_000 },
		);

		for (let index = 1; index <= 15; index += 1) {
			await submitComposer(page, `seed message ${String(index).padStart(2, "0")}`);
		}
		await expect(page.getByTestId("transcript")).toContainText("You said: seed message 15", {
			timeout: 45_000,
		});
		await page.reload();
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("transcript")).toContainText("seed message 15", {
			timeout: 15_000,
		});
		await expect(page.getByTestId("load-earlier")).toBeVisible({ timeout: 20_000 });
		const entriesResponse = page.waitForResponse(
			(response) =>
				response.request().method() === "GET" &&
				response.url().includes("/conversations/") &&
				response.url().includes("/entries?"),
		);
		await page.getByTestId("load-earlier").click();
		const entries = await entriesResponse;
		expect(entries.status()).toBe(200);
		expect(await entries.json()).toMatchObject({ entries: expect.any(Array) });
		await expect(page.getByTestId("transcript")).toContainText("seed message 01", {
			timeout: 10_000,
		});

		await page.getByTestId("attach-input").setInputFiles({
			name: "note.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("hello from the browser"),
		});
		const chip = page.locator(".att").filter({ hasText: "note.txt" });
		await expect(chip).toBeVisible();
		await expect(chip).not.toContainText("uploading", { timeout: 10_000 });
		await chip.getByRole("button").click();

		await page.goto(`${base}/workspaces`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("workspaces")).toBeVisible();
		await page.getByTestId("workspace-support-preview").click();
		await expect(page.getByTestId("workspace-support-panel")).toBeVisible({
			timeout: 15_000,
		});
		const downloadPromise = page.waitForEvent("download");
		await page.getByTestId("workspace-download-bundle").click();
		const download = await downloadPromise;
		expect(download.suggestedFilename()).toMatch(/^acornd-support-personal-.*\.tar\.gz$/);
		await expect(page.getByTestId("workspace-support-path")).toContainText("Downloaded");

		await page.goto(`${base}/settings`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("settings")).toBeVisible();
		await expect(page.getByTestId("defaults-effective-model")).toContainText("faux / faux-1", {
			timeout: 15_000,
		});
		await page.getByRole("button", { name: /People/ }).click();
		await expect(page.getByText("web-journey@example.com")).toBeVisible({
			timeout: 15_000,
		});
		await page.getByTestId("web-sign-out").click();
		await expect(page.getByTestId("web-sign-in-email")).toBeVisible({ timeout: 10_000 });
		await page.getByTestId("web-sign-in-email").fill("web-journey@example.com");
		await page.getByTestId("web-sign-in-password").fill("web journey password");
		await page.getByTestId("web-sign-in-submit").click();
		await expect(page.getByTestId("settings")).toBeVisible({ timeout: 15_000 });

		const runsResponse = page.waitForResponse((response) =>
			response.url().endsWith("/api/runs"),
		);
		await page.goto(`${base}/runs`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		const runs = await runsResponse;
		expect(runs.status()).toBe(200);
		await expect(page.getByTestId("runs")).toBeVisible();
		await expect(page.getByText("Loading runs…")).toHaveCount(0, { timeout: 10_000 });
		const rows = page.locator("table.mtbl tbody tr");
		if ((await rows.count()) === 0) {
			await expect(page.locator(".empty-pane")).toContainText("No runs");
		} else {
			await expect(rows.first()).toContainText("personal");
		}

		await page.goto(`${base}/gateways`);
		await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
		await expect(page.getByTestId("gateways")).toBeVisible();
		await expect(page.getByTestId("connect-gateway")).toHaveCount(0);
		await expect(page.getByTestId("gateway-form")).toHaveCount(0);
	});
});
