import { expect, test, type Page } from "@playwright/test";
import { defaultHostCapabilities } from "../../src/bridge";
import {
	oneTimeRow,
	pendingFixture,
	queuedRow,
} from "../../src/stories/features/SecretRequest/secretRequestStoryData";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

const TOKEN = String(queuedRow().requestId);

async function open(page: Page, options: FakeGatewayOptions): Promise<void> {
	// The desktop bridge: the preview kind serves its own transcript, not these states.
	await installFakeGateway(page, { kind: "tauri", ...options });
	await page.addInitScript(() => {
		window.localStorage.setItem("acornd.ui.workspace", JSON.stringify("home"));
	});
	await openApp(page);
}

async function callsTo(page: Page, method: string): Promise<unknown[]> {
	const calls = await fakeGatewayCalls(page);
	return calls.filter((call) => call.method === method).map((call) => call.args[0]);
}

async function swipe(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
): Promise<void> {
	const session = await page.context().newCDPSession(page);
	await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
	await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
	await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await session.detach();
}

/** Both requests wait in the other session, so no card covers the session list. */
const elsewhere = pendingFixture([
	queuedRow({ conversationId: "8" }),
	oneTimeRow({ conversationId: "8" }),
]);

test("a client that connects later gets the queued card, and answering sends the value only once", async ({
	page,
}) => {
	await open(page, pendingFixture([queuedRow()]));
	const card = page.getByTestId("secret-request-dialog");
	await expect(card).toContainText("queued");
	await page.getByTestId("secret-request-value").fill("queued-value");
	await card.getByRole("button", { name: "Save secret" }).click();
	await expect(card).toHaveCount(0);
	expect(await callsTo(page, "answer_secret_request")).toEqual([
		expect.objectContaining({ conversation: "7", requestId: TOKEN }),
	]);
	await expect(page.locator("body")).not.toContainText("queued-value");
	const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
	expect(stored).not.toContain("queued-value");
});

test("several requests in one session are stepped through and cancelled one at a time", async ({
	page,
}) => {
	await open(
		page,
		pendingFixture([queuedRow(), queuedRow({ requestId: "second", name: "NPM_TOKEN" })]),
	);
	const card = page.getByTestId("secret-request-dialog");
	await expect(card).toContainText("1 of 2");
	await card.getByRole("button", { name: "Next" }).click();
	await expect(card).toContainText("NPM_TOKEN");
	await card.getByRole("button", { name: "Cancel request" }).click();
	await expect(card).not.toContainText("NPM_TOKEN");
	await expect(card).toContainText("GITHUB_TOKEN");
	expect(await callsTo(page, "cancel_secret_request")).toEqual([
		expect.objectContaining({ requestId: "second" }),
	]);
});

for (const scenario of [
	{ name: "wide with a mouse", options: {}, touch: false },
	{
		name: "compact on touch",
		options: {
			capabilities: defaultHostCapabilities("mobile"),
			inputCapabilities: { touch: true, hover: false, pointer: "coarse" as const },
			layout: "compact" as const,
		},
		touch: true,
	},
]) {
	test.describe(scenario.name, () => {
		test.use({ hasTouch: scenario.touch });

		test("only Cancel request dismisses the secret card", async ({ page }) => {
			await open(page, { ...pendingFixture([queuedRow()]), ...scenario.options });
			const card = page.getByTestId("secret-request-dialog");
			await expect(card).toBeVisible();
			await page.getByTestId("secret-request-value").fill("half typed");

			// A corner of the window is backdrop in both layouts.
			if (scenario.touch) await page.touchscreen.tap(4, 4);
			else await page.mouse.click(4, 4);
			await page.keyboard.press("Escape");
			if (scenario.touch) {
				await swipe(page, { x: 4, y: 100 }, { x: 4, y: 600 });
				await swipe(page, { x: 4, y: 300 }, { x: 300, y: 300 });
			}

			await expect(card).toBeVisible();
			await expect(page.getByTestId("secret-request-value")).toHaveValue("half typed");
			expect(await callsTo(page, "cancel_secret_request")).toEqual([]);

			await card.getByRole("button", { name: "Cancel request" }).click();
			await expect(card).toHaveCount(0);
			expect(await callsTo(page, "cancel_secret_request")).toEqual([
				expect.objectContaining({ requestId: TOKEN }),
			]);
		});
	});
}

test("only the admin is offered every workspace", async ({ page }) => {
	const fixture = pendingFixture([queuedRow()]);
	const state = fixture.workspaceStates?.home as Record<string, unknown>;
	await open(page, { ...fixture, workspaceStates: { home: { ...state, admin: false } } });
	const card = page.getByTestId("secret-request-dialog");
	await expect(card.getByRole("button", { name: "This workspace" })).toBeVisible();
	await expect(card.getByRole("button", { name: "Every workspace" })).toHaveCount(0);
});

test("a one-time request is listed but gets no card that would store it", async ({ page }) => {
	await open(page, pendingFixture([oneTimeRow()]));
	await page.getByTestId("pending-secrets-toggle").click();
	await expect(
		page.getByTestId(`pending-secret-${String(oneTimeRow().requestId)}`),
	).toBeVisible();
	await expect(page.getByTestId("secret-request-dialog")).toHaveCount(0);
});

for (const scenario of [
	{ name: "wide with a mouse", options: {} },
	{
		name: "wide with touch",
		options: { inputCapabilities: { touch: true, hover: false, pointer: "coarse" as const } },
	},
	{
		name: "compact on mobile",
		options: { capabilities: defaultHostCapabilities("mobile"), layout: "compact" as const },
	},
	{
		name: "compact on desktop with a mouse",
		options: { layout: "compact" as const },
	},
]) {
	test(`the list takes you to the session that needs a secret, ${scenario.name}`, async ({
		page,
	}) => {
		await open(page, { ...elsewhere, ...scenario.options });
		if (scenario.options.layout === "compact") {
			await page.getByTestId("compact-sessions").click();
		}
		await expect(page.getByTestId("secret-badge-8")).toContainText("2");
		await page.getByTestId("pending-secrets-toggle").click();
		await page.getByTestId(`pending-secret-${TOKEN}`).click();
		await expect(page.getByTestId("secret-request-dialog")).toContainText("GITHUB_TOKEN");
	});
}

test("a run that ends by queuing a secret sends one desktop notification", async ({ page }) => {
	const fixture = pendingFixture([]);
	const idle = fixture.workspaceStates?.home as Record<string, unknown>;
	const session = idle.conversation as Record<string, unknown>;
	const stopped = { ...session, running: false };
	const state = { ...idle, conversation: stopped, conversations: [stopped] };
	await open(page, {
		...fixture,
		workspaceStates: { home: state },
		// The run's end arrives with the same snapshot that carries the request.
		sendScripts: {
			"7": [{ delayMs: 100, kind: "state", data: { ...state, pending: [queuedRow()] } }],
		},
	});
	await page.getByTestId("composer-input").fill("Deploy it");
	await page.getByTestId("composer-input").press("Enter");
	await expect(page.getByTestId("secret-request-dialog")).toBeVisible();
	await expect.poll(async () => (await callsTo(page, "notify_secret_needed")).length).toBe(1);
	expect(await callsTo(page, "notify_secret_needed")).toEqual([
		{ workspace: "home", conversation: "7", sessionTitle: expect.any(String) },
	]);
	expect(await callsTo(page, "notify_run_finished")).toEqual([]);
});

test("a later run in a session with a waiting secret still says it finished", async ({ page }) => {
	const fixture = pendingFixture([queuedRow()]);
	const waiting = fixture.workspaceStates?.home as Record<string, unknown>;
	const session = { ...(waiting.conversation as Record<string, unknown>), running: false };
	const state = { ...waiting, conversation: session, conversations: [session] };
	await open(page, {
		...fixture,
		workspaceStates: { home: state },
		sendScripts: { "7": [{ delayMs: 100, kind: "state", data: state }] },
	});
	await page
		.getByTestId("secret-request-dialog")
		.getByRole("button", { name: "Cancel request" })
		.click();
	await page.getByTestId("composer-input").fill("Carry on");
	await page.getByTestId("composer-input").press("Enter");
	await expect
		.poll(async () => await callsTo(page, "notify_run_finished"))
		.toEqual([expect.objectContaining({ conversation: "7", outcome: "finished" })]);
});
