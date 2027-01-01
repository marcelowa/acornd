import { expect, test, type Page } from "@playwright/test";
import { defaultHostCapabilities } from "../src/bridge";
import {
	asked,
	askedLongAgo,
	askedOnce,
	askedRemoval,
	askedTwice,
	github,
	npm,
	oneTimeRow,
	otp,
	removeGithub,
	pendingFixture,
	queuedRow,
	transcriptFixture,
} from "../src/stories/features/SecretRequest/secretRequestStoryData";
import { installFakeGateway, openApp, type FakeGatewayOptions } from "./journeys/fake-gateway";

const compact: FakeGatewayOptions = {
	capabilities: defaultHostCapabilities("mobile"),
	layout: "compact",
};

const card = transcriptFixture(askedTwice, { waiting: [github, npm] });
const offScreen = transcriptFixture(askedLongAgo, { waiting: [github] });
const answered = transcriptFixture(asked, {
	answered: [{ ...github, outcome: "saved" }],
});
const once = transcriptFixture(askedOnce, { waiting: [otp] });
const spent = transcriptFixture(asked, {
	answered: [{ ...github, outcome: "used", oneTime: true }],
});
const removal = transcriptFixture(askedRemoval(), { waiting: [removeGithub] });
const list = pendingFixture([
	queuedRow({ conversationId: "8" }),
	oneTimeRow({ conversationId: "8" }),
]);

async function open(page: Page, options: FakeGatewayOptions, theme: string): Promise<void> {
	// The desktop bridge: the preview kind serves its own transcript, not these states.
	// Session ages are relative to now; a fixed clock keeps the pictures the same next week.
	await page.clock.setFixedTime(new Date("2023-11-15T00:00:00Z"));
	await installFakeGateway(page, { kind: "tauri", ...options });
	await page.addInitScript(() => {
		window.localStorage.setItem("acornd.ui.workspace", JSON.stringify("home"));
	});
	await openApp(page, `/?theme=${theme}`);
	await page.evaluate(() => document.fonts.ready);
}

async function shoot(page: Page, name: string): Promise<void> {
	await page.evaluate(() => {
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
	});
	await expect(page).toHaveScreenshot(name);
}

for (const theme of ["dark", "light"]) {
	for (const shape of [
		{ name: "wide", options: {}, viewport: { width: 1440, height: 900 } },
		{
			name: "compact",
			options: compact,
			viewport: { width: 390, height: 844 },
		},
	]) {
		test(`queued secret card, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...card, ...shape.options }, theme);
			await expect(page.getByTestId("secret-request-card")).toHaveCount(2);
			await shoot(page, `secret-queued-${shape.name}-${theme}.png`);
		});

		test(`secret cue, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...offScreen, ...shape.options }, theme);
			await expect(page.getByTestId("secret-cue")).toBeVisible();
			await shoot(page, `secret-cue-${shape.name}-${theme}.png`);
		});

		test(`answered secret, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...answered, ...shape.options }, theme);
			await expect(page.getByTestId("secret-answered")).toBeVisible();
			await shoot(page, `secret-answered-${shape.name}-${theme}.png`);
		});

		test(`one-time secret card, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...once, ...shape.options }, theme);
			await expect(page.getByTestId("secret-request-card")).toBeVisible();
			await shoot(page, `secret-one-time-${shape.name}-${theme}.png`);
		});

		test(`removal card, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...removal, ...shape.options }, theme);
			await expect(page.getByTestId("secret-remove-card")).toBeVisible();
			await shoot(page, `secret-remove-${shape.name}-${theme}.png`);
		});

		test(`used one-time secret, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...spent, ...shape.options }, theme);
			await expect(page.getByTestId("secret-answered")).toBeVisible();
			await shoot(page, `secret-one-time-used-${shape.name}-${theme}.png`);
		});

		test(`pending secrets list, ${shape.name}, ${theme}`, async ({ page }) => {
			await page.setViewportSize(shape.viewport);
			await open(page, { ...list, ...shape.options }, theme);
			if (shape.name === "compact") await page.getByTestId("compact-sessions").click();
			await page.getByTestId("pending-secrets-toggle").click();
			await expect(
				page.getByTestId(`pending-secret-${String(queuedRow().requestId)}`),
			).toBeVisible();
			await shoot(page, `secret-pending-list-${shape.name}-${theme}.png`);
		});
	}
}
