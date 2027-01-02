import { expect, test } from "@playwright/test";
import { emitFakeMenu, installFakeGateway, openApp } from "./fake-gateway";
import { twoWorkspacesFixture } from "../../src/stories/features/Palette/paletteStoryData";

test("opens the command palette, jumps to a session and opens a window", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette")).toBeVisible();
	await page.getByTestId("palette-input").fill("vault");
	await expect(page.getByTestId("palette-item-session-6")).toBeVisible();
	await page.getByTestId("palette-input").press("Enter");
	await expect(page.getByTestId("palette")).toHaveCount(0);
	await expect(page.locator(".conv-head .ct")).toHaveText("Vault rotation notes");

	await page.keyboard.press("Control+K");
	await page.getByTestId("palette-input").fill("new session");
	await page.getByTestId("palette-item-action-new").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("New session");

	await page.keyboard.press("Control+K");
	await page.getByTestId("palette-input").fill("workspaces");
	await expect(page.getByTestId("palette-item-action-workspaces")).toBeVisible();
	await page.getByTestId("palette-item-action-workspaces").click();
	await expect(page.getByTestId("workspaces")).toBeVisible();
});

test("toggles inspector and shortcuts with keys and the shell menu", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");
	await expect(page.getByTestId("inspector")).toHaveCount(0);

	await page.keyboard.press("Control+I");
	await expect(page.getByTestId("inspector")).toBeVisible();
	await page.keyboard.press("Control+I");
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.keyboard.press("Control+I");
	await expect(page.getByTestId("inspector")).toBeVisible();

	await page.keyboard.press("Control+/");
	const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
	await expect(sheet).toBeVisible();
	await expect(sheet).toContainText("New session");
	await page.keyboard.press("Control+/");
	await expect(sheet).toHaveCount(0);

	await emitFakeMenu(page, "shortcuts");
	await expect(sheet).toBeVisible();
	await page.getByRole("button", { name: "Close" }).click();
	await expect(sheet).toHaveCount(0);

	await page.getByTestId("gateway-switcher").click();
	await expect(page.getByTestId("gateway-popover")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("gateway-popover")).toHaveCount(0);
});

test("lists every session and switches workspace from the palette", async ({ page }) => {
	await installFakeGateway(page, { ...twoWorkspacesFixture(), kind: "tauri" });
	await openApp(page);

	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette-item-session-7")).toContainText("Home");
	await expect(page.getByTestId("palette-item-session-8")).toBeVisible();
	await expect(page.getByTestId("palette-item-session-10")).toBeVisible();

	await page.getByTestId("palette-input").fill("marketing");
	await page.getByTestId("palette-input").press("Enter");
	await expect(page.locator(".conv-head .ct")).toHaveText("Pricing page");

	await page.keyboard.press("Control+K");
	await expect(page.getByTestId("palette-item-session-7")).toContainText("Marketing site");
	await page.getByTestId("palette-item-ws-home").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("First");
});
