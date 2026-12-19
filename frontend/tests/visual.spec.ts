import { test, expect, type Page } from "@playwright/test";

async function open(page: Page, path: string) {
	await page.goto(path);
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
}

for (const theme of ["dark", "light"] as const) {
	test(`console window, ${theme}`, async ({ page }) => {
		await open(page, `/?preview=1&theme=${theme}`);
		await expect(page.getByTestId("transcript")).toBeVisible();
		await expect(page).toHaveScreenshot(`window-${theme}.png`);
	});

	test(`component gallery, ${theme}`, async ({ page }) => {
		await open(page, `/?preview=1&theme=${theme}&view=gallery`);
		await expect(page.getByTestId("gallery")).toBeVisible();
		await expect(page).toHaveScreenshot(`gallery-${theme}.png`, { fullPage: true });
	});
}

test("command palette, dark", async ({ page }) => {
	await open(page, "/?preview=1&theme=dark&palette=1");
	await expect(page.getByTestId("palette")).toBeVisible();
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
	await expect(page).toHaveScreenshot("palette-dark.png");
});

test("model and effort popover, dark", async ({ page }) => {
	await open(page, "/?preview=1&theme=dark");
	await expect(page.getByTestId("transcript")).toBeVisible();
	await page.getByTestId("model-chip").click();
	await expect(page.getByTestId("model-popover")).toBeVisible();
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
	await expect(page).toHaveScreenshot("picker-dark.png");
});

test("settings, defaults and models", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 780 });
	await open(page, "/?preview=1&theme=dark&view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page).toHaveScreenshot("settings-defaults-dark.png");

	await page.getByRole("button", { name: /Models & providers/ }).click();
	await expect(page.getByText("All providers")).toBeVisible();
	await expect(page).toHaveScreenshot("settings-models-dark.png");
});

test("workspaces window, dark", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 760 });
	await open(page, "/?preview=1&theme=dark&view=workspaces");
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await expect(page).toHaveScreenshot("workspaces-dark.png");
});

test("runs window, dark", async ({ page }) => {
	await page.setViewportSize({ width: 1240, height: 800 });
	await open(page, "/?preview=1&theme=dark&view=runs");
	await expect(page.getByTestId("runs")).toBeVisible();
	await expect(page).toHaveScreenshot("runs-dark.png");
});

test("gateway switcher, dark", async ({ page }) => {
	await open(page, "/?preview=1&theme=dark");
	await expect(page.getByTestId("transcript")).toBeVisible();
	await page.getByTestId("gateway-switcher").click();
	await expect(page.getByTestId("gateway-popover")).toBeVisible();
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
	await expect(page).toHaveScreenshot("gateways-popover-dark.png");
});

test("gateways window, dark", async ({ page }) => {
	await page.setViewportSize({ width: 1120, height: 740 });
	await open(page, "/?preview=1&theme=dark&view=gateways");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await page.getByTestId("gateway-row-home").click();
	await expect(page.getByTestId("gateway-switch")).toBeVisible();
	await expect(page).toHaveScreenshot("gateways-dark.png");
});

test("keyboard shortcuts sheet, dark", async ({ page }) => {
	await open(page, "/?preview=1&theme=dark&shortcuts=1");
	await expect(page.getByTestId("shortcuts-sheet")).toBeVisible();
	await expect(page).toHaveScreenshot("shortcuts-dark.png");
});

test("nothing overflows horizontally at window minimum sizes", async ({ page }) => {
	const cases: { url: string; width: number; height: number; panes?: string[] }[] = [
		{ url: "/?preview=1&theme=dark", width: 1100, height: 760 },
		{ url: "/?preview=1&theme=dark&palette=1", width: 1100, height: 760 },
		{ url: "/?preview=1&theme=dark&shortcuts=1", width: 1100, height: 760 },
		{
			url: "/?preview=1&theme=dark&view=settings",
			width: 900,
			height: 600,
			panes: [
				"Models & providers",
				"Agents",
				"Secrets",
				"People",
				"Remote access",
				"Updates",
			],
		},
		{ url: "/?preview=1&theme=dark&view=workspaces", width: 920, height: 560 },
		{ url: "/?preview=1&theme=dark&view=runs", width: 1000, height: 620 },
		{ url: "/?preview=1&theme=dark&view=gateways", width: 900, height: 600 },
	];
	const sizes = async () =>
		await page.evaluate(() => ({
			doc: document.documentElement.scrollWidth,
			body: document.body.scrollWidth,
			width: window.innerWidth,
		}));
	for (const item of cases) {
		await page.setViewportSize({ width: item.width, height: item.height });
		await open(page, item.url);
		if (item.url.includes("view=gateways")) {
			await page.getByTestId("connect-gateway").click();
		}
		let box = await sizes();
		expect(box.doc, `${item.url} doc ${box.doc} > ${box.width}`).toBeLessThanOrEqual(
			box.width + 1,
		);
		expect(box.body, `${item.url} body ${box.body} > ${box.width}`).toBeLessThanOrEqual(
			box.width + 1,
		);
		for (const pane of item.panes ?? []) {
			await page.getByRole("button", { name: new RegExp(pane.replace("&", "\\&")) }).click();
			box = await sizes();
			expect(
				box.doc,
				`${item.url} ${pane} doc ${box.doc} > ${box.width}`,
			).toBeLessThanOrEqual(box.width + 1);
			expect(
				box.body,
				`${item.url} ${pane} body ${box.body} > ${box.width}`,
			).toBeLessThanOrEqual(box.width + 1);
		}
	}
});
