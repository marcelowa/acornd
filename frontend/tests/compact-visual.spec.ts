import { test, expect, type Page } from "@playwright/test";

async function openCompact(page: Page, theme: "dark" | "light") {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/?preview=1&layout=compact&host=mobile&theme=${theme}`);
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
}

for (const theme of ["dark", "light"] as const) {
	test(`compact console, ${theme}`, async ({ page }) => {
		await openCompact(page, theme);
		await expect(page.getByTestId("compact-shell")).toBeVisible();
		await expect(page.getByTestId("transcript")).toBeVisible();
		await expect(page).toHaveScreenshot(`compact-console-${theme}.png`);
	});

	test(`compact sessions, ${theme}`, async ({ page }) => {
		await openCompact(page, theme);
		await page.getByTestId("compact-sessions").click();
		await expect(page.getByTestId("compact-sessions")).toBeVisible();
		await expect(page).toHaveScreenshot(`compact-sessions-${theme}.png`);
	});

	test(`compact composer sheet, ${theme}`, async ({ page }) => {
		await openCompact(page, theme);
		await page.getByTestId("composer-summary-chip").click();
		await expect(page.getByTestId("composer-sheet")).toBeVisible();
		await expect(page).toHaveScreenshot(`compact-composer-sheet-${theme}.png`);
	});

	test(`compact providers, ${theme}`, async ({ page }) => {
		await openCompact(page, theme);
		await page.goto(
			`/settings/models?preview=1&view=settings&layout=compact&host=mobile&theme=${theme}`,
		);
		await expect(page.getByTestId("provider-select-openai")).toBeVisible();
		await expect(page).toHaveScreenshot(`compact-providers-${theme}.png`);
		await page.getByTestId("provider-select-openai").click();
		await expect(page.getByTestId("provider-sign-out")).toBeVisible();
		await expect(page).toHaveScreenshot(`compact-provider-${theme}.png`);
	});
}
