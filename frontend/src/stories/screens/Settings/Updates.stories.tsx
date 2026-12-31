import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { UpdateStatus } from "../../../bridge";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { waitForTestId } from "../../../storybook/play";
import {
	W10_WORKSPACE,
	clickWhenEnabled,
	settingsRoute,
	w10Fixture,
	waitForTestIdText,
	waitForText,
	type W10FixtureInput,
} from "../updateStoryData";

function updatesStory(fixture: FakeGatewayOptions) {
	return {
		storybook: {
			fixture,
			route: settingsRoute("updates"),
			workspace: W10_WORKSPACE,
		},
	};
}

function updatesFixture(
	update: Partial<UpdateStatus>,
	extra: Omit<W10FixtureInput, "updateStatus"> = {},
): FakeGatewayOptions {
	return w10Fixture({ ...extra, updateStatus: update });
}

const meta = {
	title: "Screens/Settings/Updates",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const UpdatesLoading: Story = {
	name: "Updates: Loading — skeleton",
	parameters: updatesStory(
		w10Fixture({
			overrides: { updateStatus: { gate: "update-status" } },
		}),
	),
	play: async () => {
		await waitForTestId("updates-loading");
	},
};

export const UpdatesError: Story = {
	name: "Updates: Error — gateway: update status failed: 502, Retry",
	parameters: updatesStory(
		w10Fixture({
			slice8: { errors: { updateStatus: "gateway: update status failed: 502" } },
		}),
	),
	play: async () => {
		await waitForTestId("updates-error");
		await waitForText("gateway: update status failed: 502");
		await waitForTestId("updates-retry");
	},
};

export const UpdatesActionError: Story = {
	name: "Updates: Action error — gateway: release check failed, Dismiss",
	parameters: updatesStory(
		w10Fixture({
			slice8: { errors: { checkUpdate: "gateway: release check failed" } },
		}),
	),
	play: async () => {
		await waitForTestId("update-check");
		await clickWhenEnabled("update-check");
		await waitForTestId("updates-action-error");
		await waitForText("gateway: release check failed");
		await waitForTestId("updates-action-dismiss");
	},
};

export const UpdatesUpToDate: Story = {
	name: "Updates: Up to date — v0.14.4 is current",
	parameters: updatesStory(
		updatesFixture({
			current: "v0.14.4",
			latest: "v0.14.4",
			available: false,
			failed: "",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-status");
		await waitForTestIdText("update-available", "up to date");
		await waitForTestIdText("update-current", "v0.14.4");
	},
};

export const UpdatesAvailable: Story = {
	name: "Updates: Available — v0.14.4, Install",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-status");
		await waitForTestIdText("update-available", "available");
		await waitForTestIdText("update-latest", "v0.14.4");
		await waitForTestId("update-install");
	},
};

export const UpdatesRunsActive: Story = {
	name: "Updates: Runs active — 3 runs across acornd, site",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: true,
			runs: [
				{ workspace: "acornd", runs: 2 },
				{ workspace: "site", runs: 1 },
			],
		}),
	),
	play: async () => {
		await waitForTestId("update-runs");
		await waitForTestIdText("update-runs", "3 runs across acornd, site");
		await waitForTestId("update-install");
	},
};

export const UpdatesChecking: Story = {
	name: "Updates: Checking — checking tag",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			checking: true,
			failed: "",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-status");
		await waitForText("checking");
		await waitForTestIdText("update-available", "available");
	},
};

export const UpdatesRestartRequired: Story = {
	name: "Updates: Restart required — Restart to finish the update",
	parameters: updatesStory(
		updatesFixture({
			available: false,
			failed: "",
			restartRequired: true,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-restart-required");
		await waitForText("Restart to finish the update.");
		await waitForTestId("update-restart");
	},
};

export const UpdatesInstallConfirm: Story = {
	name: "Updates: Install confirm — 3 runs across acornd, site, Stop runs and install",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: true,
			runs: [
				{ workspace: "acornd", runs: 2 },
				{ workspace: "site", runs: 1 },
			],
		}),
	),
	play: async () => {
		await waitForTestId("update-install");
		await clickWhenEnabled("update-install");
		await waitForTestId("update-install-confirm");
		await waitForTestIdText("update-install-confirm", "3 runs across acornd, site");
		await waitForTestId("update-install-stop");
	},
};

export const UpdatesRollbackConfirm: Story = {
	name: "Updates: Rollback confirm — Roll back to the previous version?",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: true,
			runs: [
				{ workspace: "acornd", runs: 2 },
				{ workspace: "site", runs: 1 },
			],
		}),
	),
	play: async () => {
		await waitForTestId("update-rollback");
		await clickWhenEnabled("update-rollback");
		await waitForTestId("update-rollback-confirm");
		await waitForText("Roll back to the previous version?");
		await waitForTestId("update-rollback-confirm-button");
	},
};

export const UpdatesInstalling: Story = {
	name: "Updates: Installing — Installing…",
	parameters: updatesStory(
		updatesFixture(
			{
				available: true,
				failed: "",
				restartRequired: false,
				runsActive: false,
				runs: [],
			},
			{ overrides: { applyUpdate: { gate: "apply-update" } } },
		),
	),
	play: async () => {
		await waitForTestId("update-install");
		await clickWhenEnabled("update-install");
		await waitForTestIdText("update-install", "Installing…");
	},
};

export const UpdatesRestarting: Story = {
	name: "Updates: Restarting — Restarting… strip",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-restart");
		await clickWhenEnabled("update-restart");
		await waitForTestId("update-restarting");
		await waitForTestIdText("update-restarting", "Restarting…");
	},
};

export const UpdatesFailed: Story = {
	name: "Updates: Failed — update: staged v0.14.4 does not run: exit status 1",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "update: staged v0.14.4 does not run: exit status 1",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("updates-failed");
		await waitForText("update: staged v0.14.4 does not run: exit status 1");
	},
};

export const UpdatesReleasesLink: Story = {
	name: "Releases link: Opens Update page with Newer release v0.14.4",
	parameters: updatesStory(
		updatesFixture({
			available: true,
			failed: "",
			restartRequired: false,
			runsActive: false,
			runs: [],
		}),
	),
	play: async () => {
		await waitForTestId("update-status");
		await clickWhenEnabled("open-releases");
		await waitForTestId("release-screen");
		await waitForText("Newer release: v0.14.4");
	},
};
