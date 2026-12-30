import { expect, test } from "@playwright/test";
import { LAB, openMobileApp } from "./journeys/mobile-app";

for (const theme of ["dark", "light"] as const) {
	test(`mobile gateway list, ${theme}`, async ({ page, baseURL }) => {
		await page.emulateMedia({ colorScheme: theme });
		await openMobileApp(page, baseURL!, { down: [LAB] });
		const lab = page.getByTestId("saved-gateway-lab.example.ts.net");
		await expect(lab).toContainText("offline");
		await lab.click();
		await expect(page.getByTestId("gateway-switch-error")).toBeVisible();
		await expect(lab).toContainText("offline");
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await expect(page).toHaveScreenshot(`mobile-gateway-list-${theme}.png`);
	});

	test(`mobile gateway details, ${theme}`, async ({ page, baseURL }) => {
		await page.emulateMedia({ colorScheme: theme });
		await openMobileApp(page, baseURL!);
		await page.getByTestId("edit-gateway-lab.example.ts.net").click();
		await expect(page.getByTestId("gateway-detail")).toContainText("online");
		await page.getByLabel("Name").fill("Home lab");
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await expect(page).toHaveScreenshot(`mobile-gateway-details-${theme}.png`);
	});
}
