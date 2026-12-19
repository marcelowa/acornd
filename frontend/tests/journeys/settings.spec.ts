import { expect, test } from "@playwright/test";
import { installFakeGateway, openApp } from "./fake-gateway";

test("shows install defaults and edits the provider model allowlist", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.locator(".title")).toHaveText("Settings — coding");

	await expect(page.getByText("Install defaults")).toBeVisible();
	await expect(page.getByText("anthropic / sonnet-4.5")).toBeVisible();
	await expect(page.getByText("Where settings come from")).toBeVisible();
	await expect(page.getByText("4 models · 2 providers")).toBeVisible();
	await expect(page.getByRole("button", { name: "medium" })).toHaveClass(/\bon\b/);

	await page.getByRole("button", { name: /Models & providers/ }).click();
	await expect(page.getByRole("button", { name: /All providers/ })).toBeVisible();
	await expect(page.getByText("5 models · 2 allowed")).toBeVisible();

	await page.getByLabel("Allow opus-4.5").click();
	await expect(page.getByText("5 models · 3 allowed")).toBeVisible();

	await page.getByLabel("Filter models").fill("haiku");
	await expect(page.getByText("haiku-4.5")).toBeVisible();
	await expect(page.getByText("opus-4.5")).toHaveCount(0);
	await page.getByLabel("Filter models").fill("");

	await page.getByRole("button", { name: "Allow all" }).click();
	await expect(page.getByText("5 models · 5 allowed")).toBeVisible();

	await page.getByRole("button", { name: /All providers/ }).click();
	await expect(page.getByText("7 allowed", { exact: true })).toBeVisible();
	await page.getByLabel("Allow o4-mini").click();
	await expect(page.getByText("8 allowed", { exact: true })).toBeVisible();

	await page.getByRole("button", { name: /OpenAI/ }).click();
	await expect(page.getByText("3 models · 3 allowed")).toBeVisible();
});
