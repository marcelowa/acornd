import { expect, test } from "@playwright/test";
import { installFakeGateway, openApp } from "./fake-gateway";

test("applies the light theme choice on the sign-in gate", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "web",
		layout: "wide",
		session: { setup: false, signedIn: false, passkeysAvailable: false },
	});
	await openApp(page, "/?theme=light");
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	expect(
		await page
			.locator("html")
			.evaluate((element) => getComputedStyle(element).getPropertyValue("--bg").trim()),
	).toBe("#f4f6f8");
});
