import { expect, test, type Page } from "@playwright/test";
import { defaultHostCapabilities } from "../../src/bridge";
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
	await session.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [from],
	});
	await session.send("Input.dispatchTouchEvent", {
		type: "touchMove",
		touchPoints: [to],
	});
	await session.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [],
	});
	await session.detach();
}

/** Both requests wait in the other session. */
const elsewhere = pendingFixture([
	queuedRow({ conversationId: "8" }),
	oneTimeRow({ conversationId: "8" }),
]);

test("a client that connects later gets the card where the agent asked, and it ends as one line", async ({
	page,
}) => {
	await open(page, transcriptFixture(asked, { waiting: [github] }));
	const card = page.getByTestId("secret-request-card");
	// Between the agent's messages, in place of the tool block.
	await expect(page.getByTestId("transcript")).toContainText(
		/needs a token.*GITHUB_TOKEN.*I will continue/s,
	);
	await expect(page.getByTestId("tool-secret")).toHaveCount(0);
	await page.getByTestId("secret-request-value").fill("queued-value");
	await card.getByRole("button", { name: "Save secret" }).click();
	await expect(card).toHaveCount(0);
	await expect(page.getByTestId("secret-answered")).toHaveText("secretGITHUB_TOKENSaved");
	expect(await callsTo(page, "answer_secret_request")).toEqual([
		expect.objectContaining({ conversation: "7", requestId: "github" }),
	]);
	await expect(page.locator("body")).not.toContainText("queued-value");
	const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
	expect(stored).not.toContain("queued-value");
});

test("an answered request stays one line for a client that connects later", async ({ page }) => {
	await open(
		page,
		transcriptFixture(asked, {
			answered: [{ ...github, outcome: "cancelled" }],
		}),
	);
	await expect(page.getByTestId("secret-answered")).toHaveText("secretGITHUB_TOKENCancelled");
	await expect(page.getByTestId("secret-request-card")).toHaveCount(0);
});

test("two requests are two cards, and cancelling one leaves the other", async ({ page }) => {
	await open(page, transcriptFixture(askedTwice, { waiting: [github, npm] }));
	const cards = page.getByTestId("secret-request-card");
	await expect(cards).toHaveCount(2);
	await cards.nth(1).getByRole("button", { name: "Cancel request" }).click();
	await expect(cards).toHaveCount(1);
	await expect(cards).toContainText("GITHUB_TOKEN");
	await expect(page.getByTestId("secret-answered")).toContainText("NPM_TOKEN");
	expect(await callsTo(page, "cancel_secret_request")).toEqual([
		expect.objectContaining({ requestId: "npm" }),
	]);
});

test("the message box stays usable while a card waits", async ({ page }) => {
	await open(page, transcriptFixture(asked, { waiting: [github] }));
	await page.getByTestId("composer-input").fill("Also tag it");
	await page.getByTestId("composer-input").press("Enter");
	await expect.poll(async () => (await callsTo(page, "send_message")).length).toBe(1);
	await expect(page.getByTestId("secret-request-card")).toBeVisible();
	expect(await callsTo(page, "cancel_secret_request")).toEqual([]);
});

for (const scenario of [
	{ name: "wide with a mouse", options: {}, focused: true },
	{
		name: "wide with touch",
		options: {
			inputCapabilities: {
				touch: true,
				hover: false,
				pointer: "coarse" as const,
			},
		},
		focused: false,
	},
	{
		name: "compact on mobile",
		options: {
			capabilities: defaultHostCapabilities("mobile"),
			inputCapabilities: {
				touch: true,
				hover: false,
				pointer: "coarse" as const,
			},
			layout: "compact" as const,
		},
		focused: false,
	},
	{
		name: "compact on desktop with a mouse",
		options: { layout: "compact" as const },
		focused: true,
	},
]) {
	test(`the cue and the list row of the open session jump to the card, ${scenario.name}`, async ({
		page,
	}) => {
		await page.setViewportSize(
			scenario.options.layout === "compact"
				? { width: 390, height: 844 }
				: { width: 1440, height: 700 },
		);
		await open(page, {
			...transcriptFixture(askedLongAgo, { waiting: [github] }),
			...scenario.options,
		});
		const transcript = page.getByTestId("transcript");
		const card = page.getByTestId("secret-request-card");
		const value = page.getByTestId("secret-request-value");
		const scrollAway = async (): Promise<void> => {
			await transcript.evaluate((element) => {
				element.scrollTop = element.scrollHeight;
			});
			await expect(page.getByTestId("secret-cue")).toHaveText("Needs a secret 1↑");
			await expect(card).not.toBeInViewport();
		};

		await scrollAway();
		await page.getByTestId("secret-cue").click();
		await expect(value).toBeInViewport();
		await expect(page.getByTestId("secret-cue")).toHaveCount(0);
		if (scenario.focused) await expect(value).toBeFocused();
		else await expect(value).not.toBeFocused();

		// Choosing the session that is already open must not empty it.
		await scrollAway();
		if (scenario.options.layout === "compact") {
			await page.getByTestId("compact-sessions").click();
		}
		await page.getByTestId("pending-secrets-toggle").click();
		await page.getByTestId("pending-secret-github").click();
		await expect(value).toBeInViewport();
		await expect(transcript).toContainText("Cut the release");
		await expect(transcript).toContainText("changelog section 5");
	});
}

for (const scenario of [
	{ name: "wide with a mouse", options: {}, touch: false },
	{
		name: "compact on touch",
		options: {
			capabilities: defaultHostCapabilities("mobile"),
			inputCapabilities: {
				touch: true,
				hover: false,
				pointer: "coarse" as const,
			},
			layout: "compact" as const,
		},
		touch: true,
	},
]) {
	test.describe(scenario.name, () => {
		test.use({ hasTouch: scenario.touch });

		test("only Cancel request dismisses the secret card", async ({ page }) => {
			await open(page, {
				...pendingFixture([queuedRow()]),
				...scenario.options,
			});
			const card = page.getByTestId("secret-request-card");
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

			// A swipe can open the phone's session list, as anywhere in the app. Come back.
			const close = page.getByTestId("compact-sessions-close");
			if (await close.isVisible()) await close.click();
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
	await open(page, {
		...fixture,
		workspaceStates: { home: { ...state, admin: false } },
	});
	const card = page.getByTestId("secret-request-card");
	await expect(card).toContainText("This workspace");
	await expect(card.getByRole("button", { name: "This workspace" })).toHaveCount(0);
	await expect(card.getByRole("button", { name: "Every workspace" })).toHaveCount(0);
});

test("a one-time value is used once from its card and never saved", async ({ page }) => {
	await open(page, transcriptFixture(askedOnce, { waiting: [otp] }));
	const card = page.getByTestId("secret-request-card");
	await expect(card).toContainText("one-time");
	await expect(card.getByRole("button", { name: "Save secret" })).toHaveCount(0);
	await expect(card.getByRole("button", { name: "This workspace" })).toHaveCount(0);
	await page.getByTestId("secret-request-value").fill("493021");
	await card.getByRole("button", { name: "Use once" }).click();
	await expect(card).toHaveCount(0);
	await expect(page.getByTestId("secret-answered")).toHaveText("secretNPM_OTPone-timeActive");
	expect(await callsTo(page, "answer_secret_request")).toEqual([
		expect.objectContaining({ conversation: "7", requestId: "otp" }),
	]);
	await expect(page.locator("body")).not.toContainText("493021");
});

for (const scenario of [
	{ name: "wide with a mouse", options: {} },
	{
		name: "wide with touch",
		options: {
			inputCapabilities: {
				touch: true,
				hover: false,
				pointer: "coarse" as const,
			},
		},
	},
	{
		name: "compact on mobile",
		options: {
			capabilities: defaultHostCapabilities("mobile"),
			layout: "compact" as const,
		},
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
		await expect(page.getByRole("form", { name: "Set GITHUB_TOKEN" })).toBeVisible();
	});
}

for (const choice of [
	{ press: "Remove", method: "answer_secret_request", line: "secretGITHUB_TOKENRemoved" },
	{ press: "Keep", method: "cancel_secret_request", line: "secretGITHUB_TOKENKept" },
]) {
	test(`a removal waits for the person, who presses ${choice.press}`, async ({ page }) => {
		await open(page, transcriptFixture(askedRemoval(), { waiting: [removeGithub] }));
		const card = page.getByTestId("secret-remove-card");
		await expect(card).toContainText("worker and sandbox will restart");
		await expect(card.getByTestId("secret-request-value")).toHaveCount(0);
		expect(await callsTo(page, "answer_secret_request")).toEqual([]);
		await card.getByRole("button", { name: choice.press }).click();
		await expect(card).toHaveCount(0);
		await expect(page.getByTestId("secret-answered")).toHaveText(choice.line);
		expect(await callsTo(page, choice.method)).toEqual([
			expect.objectContaining({ requestId: "remove-github" }),
		]);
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
			"7": [
				{
					delayMs: 100,
					kind: "state",
					data: { ...state, pending: [queuedRow()] },
				},
			],
		},
	});
	await page.getByTestId("composer-input").fill("Deploy it");
	await page.getByTestId("composer-input").press("Enter");
	await expect(page.getByTestId("secret-request-card")).toBeVisible();
	await expect.poll(async () => (await callsTo(page, "notify_secret_needed")).length).toBe(1);
	expect(await callsTo(page, "notify_secret_needed")).toEqual([
		{ workspace: "home", conversation: "7", sessionTitle: expect.any(String) },
	]);
	expect(await callsTo(page, "notify_run_finished")).toEqual([]);
});

test("a later run in a session with a waiting secret still says it finished", async ({ page }) => {
	const fixture = pendingFixture([queuedRow()]);
	const waiting = fixture.workspaceStates?.home as Record<string, unknown>;
	const session = {
		...(waiting.conversation as Record<string, unknown>),
		running: false,
	};
	const state = { ...waiting, conversation: session, conversations: [session] };
	await open(page, {
		...fixture,
		workspaceStates: { home: state },
		sendScripts: { "7": [{ delayMs: 100, kind: "state", data: state }] },
	});
	await page
		.getByTestId("secret-request-card")
		.getByRole("button", { name: "Cancel request" })
		.click();
	await page.getByTestId("composer-input").fill("Carry on");
	await page.getByTestId("composer-input").press("Enter");
	await expect
		.poll(async () => await callsTo(page, "notify_run_finished"))
		.toEqual([expect.objectContaining({ conversation: "7", outcome: "finished" })]);
});
