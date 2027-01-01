import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	clickDialogButton,
	clickTestId,
	fillTestId,
	findButtonIn,
	findTestId,
	holdBridgeMethod,
	waitFor,
	waitForDialogText,
	waitForTestId,
	waitForTestIdText,
	waitUntil,
	waitUntilGone,
} from "../../../storybook/play";
import {
	answeredTurns,
	asked,
	askedLong,
	askedLongAgo,
	askedOnce,
	askedRemoval,
	askedTwice,
	github,
	long,
	npm,
	openSecretRequest,
	otp,
	removeGithub,
	revealCard,
	scrollPast,
	secretFixture,
	shownCard,
	transcriptFixture,
} from "./secretRequestStoryData";

const SECRET_REFUSAL =
	"This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.";

const meta = {
	title: "Features/SecretRequest",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SecretRequestCard: Story = {
	name: "Secret request: Set TOKEN — existing value kept blank",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitFor(() => {
			const input = findTestId("secret-request-value");
			return input instanceof HTMLInputElement &&
				input.placeholder === "blank keeps the stored value"
				? input
				: null;
		}, "the existing secret placeholder did not appear");
	},
};

export const SecretRequestEnvironmentEngine: Story = {
	name: "Secret request: Environment engine — value enters the sandbox",
	parameters: {
		storybook: {
			fixture: secretFixture({ substitutes: false }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText("secret-request-card", "Commands can read this value.");
	},
};

export const SecretRequestHostsRequired: Story = {
	name: "Secret request: Allowed hosts — required, Save disabled",
	parameters: {
		storybook: {
			fixture: secretFixture({ request: { hosts: undefined } }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText(
			"secret-request-card",
			"A secret with no hosts cannot be used on this engine.",
		);
	},
};

export const SecretRequestValidationDisabled: Story = {
	name: "Secret request: Validation — Choose at least one location, Save disabled",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickTestId("secret-request-sub-headers");
		await clickTestId("secret-request-sub-body");
		await waitForDialogText("secret-request-card", "Choose at least one location.");
		await waitUntil(() => {
			const button = findButtonIn("secret-request-card", "Save secret");
			return button !== null && button.disabled;
		}, "Save secret did not become disabled");
	},
};

export const SecretRequestSaving: Story = {
	name: "Secret request: Saving — Saving… disabled",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		holdBridgeMethod("answerSecretRequest");
		await clickDialogButton("secret-request-card", "Save secret");
		await waitForTestIdText("secret-request-card", "Saving…");
	},
};

export const SecretRequestSaveError: Story = {
	name: "Secret request: Save error — Nothing was saved",
	parameters: {
		storybook: {
			fixture: secretFixture({ error: SECRET_REFUSAL }),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickDialogButton("secret-request-card", "Save secret");
		await waitForDialogText("secret-request-card", SECRET_REFUSAL);
	},
};

export const SecretRequestCancelled: Story = {
	name: "Secret request: Cancel request — the card is removed",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickDialogButton("secret-request-card", "Cancel request");
		await waitUntilGone("secret-request-card");
	},
};

function state(fixture: ReturnType<typeof transcriptFixture>) {
	return { storybook: { fixture, workspace: "home" } };
}

async function reveal(): Promise<void> {
	revealCard(await shownCard());
}

export const SecretRequestPending: Story = {
	name: "Secret request: Pending — card where the agent asked",
	parameters: state(transcriptFixture(asked, { waiting: [github] })),
	play: reveal,
};

export const SecretRequestDraft: Story = {
	name: "Secret request: Pending — value typed, message draft in the composer",
	parameters: state(transcriptFixture(asked, { waiting: [github] })),
	play: async () => {
		await reveal();
		await fillTestId("secret-request-value", "ghp_exampleexample");
		await fillTestId("composer-input", "Also tag the release as a draft.");
	},
};

export const SecretRequestNotAdmin: Story = {
	name: "Secret request: Not an admin — This workspace only",
	parameters: state(transcriptFixture(asked, { waiting: [github], admin: false })),
	play: reveal,
};

export const SecretRequestOptions: Story = {
	name: "Secret request: Options open — locations, placeholder, format hint",
	parameters: state(transcriptFixture(asked, { waiting: [github] })),
	play: async () => {
		const card = await shownCard();
		card.querySelector("summary")?.click();
		revealCard(card);
	},
};

export const SecretRequestLong: Story = {
	name: "Secret request: Long name, description and hosts",
	parameters: state(transcriptFixture(askedLong, { waiting: [long] })),
	play: reveal,
};

export const SecretRequestSeveral: Story = {
	name: "Secret request: Two requests, a card at each point",
	parameters: state(transcriptFixture(askedTwice, { waiting: [github, npm] })),
	play: reveal,
};

export const SecretRequestOffScreen: Story = {
	name: "Secret request: Off screen — Needs a secret cue above the composer",
	parameters: state(transcriptFixture(askedLongAgo, { waiting: [github] })),
	play: scrollPast,
};

export const SecretRequestList: Story = {
	name: "Secret request: Off screen — Needs a secret list open",
	parameters: state(transcriptFixture(askedLongAgo, { waiting: [github] })),
	play: async () => {
		await scrollPast();
		const control = await waitFor(
			() => findTestId("pending-secrets-toggle") ?? findTestId("compact-sessions"),
			"no way to the list",
		);
		control.click();
		if (control.getAttribute("data-testid") === "compact-sessions") {
			await clickTestId("pending-secrets-toggle");
		}
		await waitForTestId("pending-secret-github");
	},
};

export const SecretRequestJumped: Story = {
	name: "Secret request: Jumped — card back in view",
	parameters: state(transcriptFixture(askedLongAgo, { waiting: [github] })),
	play: async () => {
		await scrollPast();
		await clickTestId("secret-cue");
	},
};

export const SecretRequestSaved: Story = {
	name: "Secret request: Answered — Saved, one line",
	parameters: state(
		transcriptFixture(answeredTurns("saved"), {
			answered: [{ ...github, outcome: "saved" }],
		}),
	),
	play: async () => {
		await shownCard("secret-answered");
	},
};

export const SecretRequestAnsweredCancelled: Story = {
	name: "Secret request: Answered — Cancelled, one line",
	parameters: state(
		transcriptFixture(answeredTurns("cancelled"), {
			answered: [{ ...github, outcome: "cancelled" }],
		}),
	),
	play: async () => {
		await shownCard("secret-answered");
	},
};

export const SecretRequestOneTime: Story = {
	name: "Secret request: One-time — no scope, Use once",
	parameters: state(transcriptFixture(askedOnce, { waiting: [otp] })),
	play: reveal,
};

const NO_PROXY_REFUSAL =
	"The workspace no longer has a running secrets proxy, so the one-time value was not applied. The request is still waiting; cancel it or try again.";

export const SecretRequestOneTimeRefused: Story = {
	name: "Secret request: One-time — refused, value kept",
	parameters: state(transcriptFixture(askedOnce, { waiting: [otp], error: NO_PROXY_REFUSAL })),
	play: async () => {
		await reveal();
		await fillTestId("secret-request-value", "493021");
		await clickDialogButton("secret-request-card", "Use once");
		await waitForDialogText("secret-request-card", NO_PROXY_REFUSAL);
	},
};

function ended(outcome: "active" | "used" | "unused") {
	return state(
		transcriptFixture(answeredTurns("saved", otp), {
			answered: [{ ...otp, outcome }],
		}),
	);
}

async function showAnswered(): Promise<void> {
	await shownCard("secret-answered");
}

export const SecretRequestOneTimeActive: Story = {
	name: "Secret request: One-time — Active, one line",
	parameters: ended("active"),
	play: showAnswered,
};

export const SecretRequestOneTimeUsed: Story = {
	name: "Secret request: One-time — Used, one line",
	parameters: ended("used"),
	play: showAnswered,
};

export const SecretRequestOneTimeUnused: Story = {
	name: "Secret request: One-time — Not used, one line",
	parameters: ended("unused"),
	play: showAnswered,
};

function removal(overrides: Partial<typeof removeGithub> = {}, admin = true) {
	const request = { ...removeGithub, ...overrides };
	return state(transcriptFixture(askedRemoval(request), { waiting: [request], admin }));
}

async function revealRemoval(): Promise<void> {
	revealCard(await shownCard("secret-remove-card"));
}

export const SecretRequestRemove: Story = {
	name: "Secret request: Remove — Keep or Remove, worker and sandbox will restart",
	parameters: removal(),
	play: revealRemoval,
};

export const SecretRequestRemoveRevealsGlobal: Story = {
	name: "Secret request: Remove — the global value applies again",
	parameters: removal({ revealsGlobal: true, restartKind: undefined }),
	play: revealRemoval,
};

export const SecretRequestRemoveNotAdmin: Story = {
	name: "Secret request: Remove global — not an admin, Remove disabled",
	parameters: removal({ scope: "global", restartKind: "worker" }, false),
	play: revealRemoval,
};

const GONE_REFUSAL = "GITHUB_TOKEN is no longer stored, so nothing was removed";

export const SecretRequestRemoveRefused: Story = {
	name: "Secret request: Remove — refused, card kept",
	parameters: state(
		transcriptFixture(askedRemoval(), { waiting: [removeGithub], error: GONE_REFUSAL }),
	),
	play: async () => {
		await revealRemoval();
		await clickDialogButton("secret-remove-card", "Remove");
		await waitForDialogText("secret-remove-card", GONE_REFUSAL);
	},
};

function removalEnded(outcome: "removed" | "kept") {
	return state(transcriptFixture(askedRemoval(), { answered: [{ ...removeGithub, outcome }] }));
}

export const SecretRequestRemoved: Story = {
	name: "Secret request: Answered — Removed, one line",
	parameters: removalEnded("removed"),
	play: showAnswered,
};

export const SecretRequestKept: Story = {
	name: "Secret request: Answered — Kept, one line",
	parameters: removalEnded("kept"),
	play: showAnswered,
};

export const SecretRequestKeyboard: Story = {
	name: "Secret request: Keyboard open — value field above the composer",
	parameters: state(transcriptFixture(asked, { waiting: [github] })),
	globals: { layout: "compact", input: "touch", host: "mobile" },
	play: async () => {
		const card = await shownCard();
		const screen = document.querySelector<HTMLElement>(".storybook-phone-screen");
		screen?.style.setProperty("--keyboard-inset", "300px");
		const value = await waitForTestId("secret-request-value");
		value.focus({ preventScroll: true });
		revealCard(card);
	},
};
