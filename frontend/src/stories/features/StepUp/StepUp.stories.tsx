import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	clickEnabledTestId,
	fillTestId,
	holdBridgeMethod,
	waitForDialogText,
	waitForTestId,
	waitForTestIdText,
} from "../../../storybook/play";
import { openStepUp, stepUpFixture } from "./stepUpStoryData";

const PEOPLE_ROUTE = "/settings/people?workspace=home&view=settings";

const meta = {
	title: "Features/StepUp",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const StepUpPasswordOnly: Story = {
	name: "Step-up: Password only — Enter your password to continue.",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await waitForDialogText("step-up-dialog", "Enter your password to continue.");
	},
};

export const StepUpPasskeyAvailable: Story = {
	name: "Step-up: Passkey available — Use a passkey instead",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: true }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await waitForTestId("step-up-passkey");
		await waitForDialogText("step-up-dialog", "or use a passkey");
	},
};

export const StepUpBusy: Story = {
	name: "Step-up: Busy — Confirming…",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		holdBridgeMethod("verifySession");
		await fillTestId("step-up-password", "right password");
		await clickEnabledTestId("step-up-submit");
		await waitForTestIdText("step-up-submit", "Confirming…");
	},
};

export const StepUpError: Story = {
	name: "Step-up: Error — that password was not right",
	parameters: {
		storybook: {
			fixture: stepUpFixture({ passkeysAvailable: false }),
			route: PEOPLE_ROUTE,
			workspace: "home",
		},
	},
	play: async () => {
		await openStepUp();
		await fillTestId("step-up-password", "wrong");
		await clickEnabledTestId("step-up-submit");
		await waitForTestId("step-up-error");
		await waitForTestIdText("step-up-error", "that password was not right");
	},
};
