import { expect, test } from "@playwright/test";
import { fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

test("starts a new session, sends a message and updates the transcript", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page);
	await expect(page.getByTestId("transcript")).toContainText("Two clients on one workspace");

	await page.getByTestId("new-session").click();
	await expect(page.locator(".conv-head .ct")).toHaveText("New session");
	await expect(page.getByTestId("transcript")).not.toContainText("Two clients on one workspace");
	await expect(page.getByTestId("transcript").locator(".entry")).toHaveCount(0);

	const input = page.getByTestId("composer-input");
	await expect(page.getByTestId("send")).toBeDisabled();
	await input.fill("Run the journey suite");
	await expect(page.getByTestId("send")).toBeEnabled();
	await page.getByTestId("send").click();
	await expect(page.getByTestId("transcript")).toContainText("Run the journey suite");
	await expect(input).toHaveValue("");

	await input.fill("Second message");
	await input.press("Enter");
	await expect(page.getByTestId("transcript")).toContainText("Second message");
	await expect(page.getByTestId("transcript").locator(".entry")).toHaveCount(2);

	const calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "snapshot")).toBe(true);
});
