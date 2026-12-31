import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	clickTestId,
	fillTestId,
	findTestId,
	waitFor,
	waitForTestId,
} from "../../../storybook/play";
import type { SecretCardRequest } from "./SecretCard";
import { revealCard, SecretCardConsole } from "./SecretCardConsole";
import {
	answered,
	asked,
	askedLong,
	askedLongAgo,
	askedTwice,
	cardFixture,
	github,
	long,
	npm,
} from "./secretCardData";

const meta = {
	title: "Changes/SecretRequest/Card",
	component: SecretCardConsole,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof SecretCardConsole>;

export default meta;
type Story = StoryObj<typeof meta>;

const one = [github];
const two = [github, npm];
const longOne = [long];
const saved: SecretCardRequest[] = [{ ...github, outcome: "saved" }];
const cancelled: SecretCardRequest[] = [{ ...github, outcome: "cancelled" }];

function state(turns: typeof asked, requests: SecretCardRequest[]) {
	return {
		args: { requests },
		parameters: { storybook: { fixture: cardFixture(turns, requests), workspace: "home" } },
	};
}

async function card(requestId = "github"): Promise<HTMLElement> {
	const found = await waitForTestId(`secret-card-${requestId}`, { timeoutMs: 6000 });
	// Let the transcript finish its own scroll to the end first.
	await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
	return found;
}

async function showCard(requestId?: string): Promise<void> {
	revealCard(await card(requestId));
}

/** Leave the card above the view, as after a long run of later messages. */
async function scrollPast(): Promise<void> {
	await card();
	await waitFor(() => {
		const transcript = findTestId("transcript");
		if (transcript === null) return null;
		transcript.scrollTop = transcript.scrollHeight;
		return findTestId("secret-cue");
	}, "the off-screen cue did not appear");
}

export const PendingCard: Story = {
	name: "Pending: card where the agent asked",
	...state(asked, one),
	play: () => showCard(),
};

export const PendingWithDraft: Story = {
	name: "Pending: value typed, message draft in the composer",
	...state(asked, one),
	play: async () => {
		await showCard();
		await fillTestId("secret-card-github-value", "ghp_exampleexample");
		await fillTestId("composer-input", "Also tag the release as a draft.");
	},
};

export const NonAdmin: Story = {
	name: "Scope: not an admin — This workspace only",
	...state(asked, one),
	args: { requests: one, admin: false },
	play: () => showCard(),
};

export const Options: Story = {
	name: "Pending: Options open — locations, placeholder, format hint",
	...state(asked, one),
	args: { requests: one, optionsOpen: true },
	play: () => showCard(),
};

export const LongText: Story = {
	name: "Pending: long name, description and hosts",
	...state(askedLong, longOne),
	play: async () => {
		await showCard("long");
	},
};

export const Several: Story = {
	name: "Pending: two requests, a card at each point",
	...state(askedTwice, two),
	play: async () => {
		await showCard();
	},
};

export const OffScreen: Story = {
	name: "Off screen: Needs a secret cue above the composer",
	...state(askedLongAgo, one),
	play: scrollPast,
};

export const JumpList: Story = {
	name: "Jump: Needs a secret list open, card off screen",
	...state(askedLongAgo, one),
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

export const Jumped: Story = {
	name: "Jump: card back in view, value focused",
	...state(askedLongAgo, one),
	play: async () => {
		await scrollPast();
		await clickTestId("secret-cue");
	},
};

export const Saved: Story = {
	name: "Answered: Saved, one line",
	...state(answered("saved"), saved),
	play: async () => {
		await card();
	},
};

export const Cancelled: Story = {
	name: "Answered: Cancelled, one line",
	...state(answered("cancelled"), cancelled),
	play: async () => {
		await card();
	},
};

export const KeyboardOpen: Story = {
	name: "Keyboard open: value field above the composer",
	...state(asked, one),
	globals: { layout: "compact", input: "touch", host: "mobile" },
	play: async () => {
		const found = await card();
		const screen = document.querySelector<HTMLElement>(".storybook-phone-screen");
		screen?.style.setProperty("--keyboard-inset", "300px");
		const value = await waitForTestId("secret-card-github-value");
		value.focus({ preventScroll: true });
		revealCard(found);
	},
};
