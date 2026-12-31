import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	clickDialogButton,
	clickTestId,
	findButtonIn,
	findTestId,
	holdBridgeMethod,
	waitFor,
	waitForDialogText,
	waitForTestIdText,
	waitUntil,
	waitUntilGone,
} from "../../../storybook/play";
import {
	openSecretRequest,
	pendingFixture,
	queuedRow,
	secretFixture,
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
				input.placeholder === "leave blank to keep the stored value"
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
		await waitForDialogText("secret-request-dialog", "sandbox environment");
		await waitForDialogText(
			"secret-request-dialog",
			"The value enters this sandbox's environment, where a command can read it.",
		);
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
			"secret-request-dialog",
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
		await waitForDialogText("secret-request-dialog", "Choose at least one location.");
		await waitUntil(() => {
			const button = findButtonIn("secret-request-dialog", "Save secret");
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
		await clickDialogButton("secret-request-dialog", "Save secret");
		await waitForTestIdText("secret-request-dialog", "Saving…");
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
		await clickDialogButton("secret-request-dialog", "Save secret");
		await waitForDialogText("secret-request-dialog", SECRET_REFUSAL);
	},
};

export const SecretRequestCancelled: Story = {
	name: "Secret request: Cancelled — Cancel request closes the card",
	parameters: {
		storybook: {
			fixture: secretFixture(),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await clickDialogButton("secret-request-dialog", "Cancel request");
		await waitUntilGone("secret-request-dialog");
	},
};

export const SecretRequestQueued: Story = {
	name: "Secret request: Queued — queued tag on Set GITHUB_TOKEN",
	parameters: {
		storybook: {
			fixture: pendingFixture([queuedRow()]),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText("secret-request-dialog", "queued");
	},
};

export const SecretRequestQueuedSeveral: Story = {
	name: "Secret request: Queued — 1 of 2 with Next",
	parameters: {
		storybook: {
			fixture: pendingFixture([
				queuedRow(),
				queuedRow({ requestId: "second", name: "NPM_TOKEN", existing: false }),
			]),
			workspace: "home",
		},
	},
	play: async () => {
		await openSecretRequest();
		await waitForDialogText("secret-request-dialog", "1 of 2");
	},
};
