import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";
import {
	settingsFixture,
	settingsRoute,
	type SettingsFixtureInput,
} from "./settingsGeneralFixtures";

const meta = {
	title: "Screens/Settings/Devices",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function storyParameters(route: string, input: SettingsFixtureInput = {}) {
	return {
		storybook: {
			fixture: settingsFixture(input),
			route,
			workspace: "home",
		},
	};
}

async function waitForCondition(
	check: () => boolean,
	message: string,
	timeoutMs = 3000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
	}
	throw new Error(message);
}

async function waitForText(testId: string, text: string): Promise<HTMLElement> {
	let found: HTMLElement | null = null;
	await waitForCondition(() => {
		const element = findTestId(testId);
		if (element === null || !(element.textContent ?? "").includes(text)) return false;
		found = element;
		return true;
	}, `data-testid="${testId}" did not contain "${text}"`);
	if (found === null) throw new Error(`data-testid="${testId}" disappeared`);
	return found;
}

export const DevicesLoading: Story = {
	name: "Devices: Loading — progress bar and skeleton",
	parameters: storyParameters(settingsRoute("devices"), {
		overrides: { listSessions: { gate: "settings-devices-hold" } },
	}),
	play: async () => {
		await waitForTestId("devices-loading");
	},
};

export const DevicesError: Story = {
	name: "Devices: Error — Retry and this install has no session store yet",
	parameters: storyParameters(settingsRoute("devices"), {
		session: { errors: { listSessions: "this install has no session store yet" } },
	}),
	play: async () => {
		await waitForText("devices-error", "this install has no session store yet");
		await waitForTestId("devices-retry");
	},
};

export const DevicesCards: Story = {
	name: "Devices: Cards — This computer current, Phone",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-cards");
		await waitForText("device-row-dev-this", "current");
	},
};

export const DevicesEmpty: Story = {
	name: "Devices: Empty — No devices are signed in.",
	parameters: storyParameters(settingsRoute("devices"), {
		session: { devices: [] },
	}),
	play: async () => {
		await waitForText("devices-empty", "No devices are signed in.");
	},
};

export const DevicesConfirmOne: Story = {
	name: "Devices: Sign out one — Sign out Phone? dialog",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-cards");
		await clickTestId("device-sign-out-dev-other");
		await waitForText("device-confirm-dialog", "Sign out Phone?");
	},
};

export const DevicesConfirmOneError: Story = {
	name: "Devices: Sign out one error — gateway: that session could not be ended",
	parameters: storyParameters(settingsRoute("devices"), {
		session: {
			errors: { revokeSession: "gateway: that session could not be ended" },
		},
	}),
	play: async () => {
		await waitForTestId("devices-cards");
		await clickTestId("device-sign-out-dev-other");
		await clickTestId("device-confirm-submit");
		await waitForText("device-confirm-error", "gateway: that session could not be ended");
	},
};

export const DevicesActionError: Story = {
	name: "Devices: Action error — gateway sentence and Dismiss",
	parameters: storyParameters(settingsRoute("devices"), {
		session: {
			errors: { revokeSession: "gateway: that session could not be ended" },
		},
	}),
	play: async () => {
		await waitForTestId("devices-cards");
		await clickTestId("device-sign-out-dev-other");
		await clickTestId("device-confirm-submit");
		await waitForText("device-confirm-error", "gateway: that session could not be ended");
		await clickTestId("device-confirm-cancel");
		await waitForText("devices-action-error", "gateway: that session could not be ended");
	},
};

export const DevicesConfirmAll: Story = {
	name: "Devices: Sign out all — Sign out every device? dialog",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-cards");
		await clickTestId("devices-sign-out-all");
		await waitForText("device-confirm-dialog", "This browser will be signed out too.");
	},
};
