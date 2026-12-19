import { expect, test } from "@playwright/test";
import { installFakeGateway, openApp } from "./fake-gateway";

test("creates and forgets a workspace", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page, "/?view=workspaces");
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await expect(page.locator(".ttl")).toHaveText("acornd");

	const input = page.getByLabel("New workspace name");
	await input.fill("docs");
	await page.getByTestId("create-workspace").click();
	await expect(page.locator(".ttl")).toHaveText("docs");
	await expect(page.locator(".wsrow .nm", { hasText: "docs" })).toBeVisible();
	await expect(input).toHaveValue("");

	await page.getByTestId("forget-workspace").click();
	await expect(page.locator(".ttl")).toHaveText("Personal");
	await expect(page.locator(".wsrow .nm", { hasText: "docs" })).toHaveCount(0);
	await expect(page.getByTestId("forget-workspace")).toBeDisabled();
});
