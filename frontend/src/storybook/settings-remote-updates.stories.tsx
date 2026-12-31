import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import type { RemoteStatus, UpdateStatus } from "../bridge";
import type { FakeGatewayOptions } from "./fakeGateway";
import { findTestId, waitForTestId } from "./play";
import {
	W10_WORKSPACE,
	clickWhenEnabled,
	fillTestId,
	holdBridgeCall,
	settingsRoute,
	w10Fixture,
	waitFor,
	waitForTestIdText,
	waitForText,
	type W10FixtureInput,
} from "./w10StoryData";

const CONFIGURED_REMOTE: RemoteStatus = {
	configured: true,
	hostname: "acornd.waisman.dev",
	zoneId: "zone-acornd",
	accountId: "account-acornd",
	updated: "2026-12-17T14:02:11Z",
	tunnel: "connected",
	tunnelDetail: "connector running",
	restartRequired: false,
	steps: [
		{ name: "tunnel", created: true },
		{ name: "ingress", created: true },
		{ name: "dns", created: false, moved: true, detail: "points here" },
	],
};

function remoteStory(fixture: FakeGatewayOptions) {
	return {
		storybook: {
			fixture,
			route: settingsRoute("remote"),
			workspace: W10_WORKSPACE,
		},
	};
}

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

async function fillTokenAndPreview(): Promise<void> {
	await fillTestId("remote-token", "cf-token");
	await clickWhenEnabled("remote-preview");
	await waitForTestIdText("remote-zones", "acornd.app");
	await waitFor(() => {
		const zone = findTestId("remote-zone");
		return zone instanceof HTMLSelectElement && zone.value === "acornd.app";
	}, "remote zone did not select acornd.app");
}

const meta = {
	title: "Screens/Settings/Install",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const RemoteLoading: Story = {
	name: "Remote access loading — skeleton",
	parameters: remoteStory(
		w10Fixture({
			overrides: { remoteStatus: { gate: "remote-status" } },
		}),
	),
	play: async () => {
		await waitForTestId("remote-loading");
	},
};

export const RemoteError: Story = {
	name: "Remote access error — gateway: remote status failed: 502, Retry",
	parameters: remoteStory(
		w10Fixture({
			remote: { statusError: "gateway: remote status failed: 502" },
		}),
	),
	play: async () => {
		await waitForTestId("remote-error");
		await waitForText("gateway: remote status failed: 502");
		await waitForTestId("remote-retry");
	},
};

export const RemoteActionError: Story = {
	name: "Remote access action error — gateway: token cannot list zones, Dismiss",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: { configured: false },
				previewError: "gateway: token cannot list zones",
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-token");
		await fillTestId("remote-token", "bad-token");
		await clickWhenEnabled("remote-preview");
		await waitForTestId("remote-action-error");
		await waitForText("gateway: token cannot list zones");
		await waitForTestId("remote-action-dismiss");
	},
};

export const RemoteNotConfigured: Story = {
	name: "Remote access not configured — steps, Waiting for the tunnel to be made",
	parameters: remoteStory(
		w10Fixture({
			remote: { status: { configured: false } },
		}),
	),
	play: async () => {
		await waitForTestId("remote-status");
		await waitForTestIdText("remote-configured", "not configured");
		await waitForText("Waiting for the tunnel to be made");
	},
};

export const RemotePreviewZones: Story = {
	name: "Remote access token preview — zone acornd.app",
	parameters: remoteStory(
		w10Fixture({
			remote: { status: { configured: false } },
		}),
	),
	play: async () => {
		await waitForTestId("remote-token");
		await fillTokenAndPreview();
	},
};

export const RemoteApplyError: Story = {
	name: "Remote access apply error — gateway: creating tunnel failed: 502",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: { configured: false },
				applyError: "gateway: creating tunnel failed: 502",
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-token");
		await fillTokenAndPreview();
		await fillTestId("remote-hostname", "console.acornd.app");
		await clickWhenEnabled("remote-apply");
		await waitForTestId("remote-action-error");
		await waitForText("gateway: creating tunnel failed: 502");
	},
};

export const RemoteApplyBusy: Story = {
	name: "Remote access applying — Making it…",
	parameters: remoteStory(
		w10Fixture({
			remote: { status: { configured: false } },
		}),
	),
	play: async () => {
		await waitForTestId("remote-token");
		await fillTokenAndPreview();
		holdBridgeCall("remoteApply");
		await fillTestId("remote-hostname", "console");
		await clickWhenEnabled("remote-apply");
		await waitForTestIdText("remote-apply", "Making it…");
	},
};

export const RemoteConfigured: Story = {
	name: "Remote access configured, no restart needed — status fields and steps",
	parameters: remoteStory(
		w10Fixture({
			remote: { status: CONFIGURED_REMOTE },
		}),
	),
	play: async () => {
		await waitForTestId("remote-status");
		await waitForTestIdText("remote-configured", "configured");
		await waitForText("no restart needed");
		await waitForTestIdText("remote-tunnel", "the tunnel is connected");
		await waitForTestId("remote-steps");
		await waitForText("pointed dns · points here");
	},
};

export const RemoteRestartRequired: Story = {
	name: "Remote access restart required — Turn it on",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: {
					...CONFIGURED_REMOTE,
					restartRequired: true,
					tunnel: "starting",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-status");
		await waitForText("restart required");
		await waitForText("Restart to start the tunnel.");
		await waitForTestIdText("remote-enable", "Turn it on");
	},
};

export const RemoteRestarting: Story = {
	name: "Remote access restarting — Restarting… tag, no Turn it on button",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: {
					...CONFIGURED_REMOTE,
					restartRequired: true,
					tunnel: "starting",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-enable");
		await waitForTestIdText("remote-enable", "Turn it on");
		await clickWhenEnabled("remote-enable");
		await waitForTestId("remote-restarting");
		await waitForTestIdText("remote-restarting", "Restarting…");
		await waitFor(
			() => findTestId("remote-enable") === null,
			"the Turn it on button stayed visible after the restart started",
		);
	},
};

export const RemoteCheckOk: Story = {
	name: "Remote access check ok — answers as acornd, status 200",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: CONFIGURED_REMOTE,
				check: {
					ok: true,
					status: 200,
					detail: "the hostname answers as this acornd",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-check");
		await clickWhenEnabled("remote-check");
		await waitForTestId("remote-check-result");
		await waitForTestIdText("remote-check-result", "answers as acornd");
		await waitForText("status 200 · answers as acornd");
	},
};

export const RemoteCheckFailed: Story = {
	name: "Remote access check failed — redirects to Cloudflare Access, not acornd",
	parameters: remoteStory(
		w10Fixture({
			remote: {
				status: CONFIGURED_REMOTE,
				check: {
					ok: false,
					status: 302,
					detail: "the hostname still redirects to Cloudflare Access",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("remote-check");
		await clickWhenEnabled("remote-check");
		await waitForTestId("remote-check-result");
		await waitForTestIdText("remote-check-result", "not acornd");
		await waitForText("redirects to Cloudflare Access");
	},
};

export const UpdatesLoading: Story = {
	name: "Updates loading — skeleton",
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
	name: "Updates error — gateway: update status failed: 502, Retry",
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
	name: "Updates action error — gateway: release check failed, Dismiss",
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
	name: "Updates up to date — v0.14.4 is current",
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
	name: "Update available — v0.14.4, Install",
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
	name: "Update available, runs active — 3 runs across acornd, site",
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
	name: "Updates checking — checking tag",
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
	name: "Updates restart required — Restart to finish the update",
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
	name: "Updates install confirm — 3 runs across acornd, site, Stop runs and install",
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
	name: "Updates rollback confirm — Roll back to the previous version?",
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
	name: "Updates installing — Installing…",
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
	name: "Updates restarting — Restarting… strip",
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
	name: "Updates failed — update: staged v0.14.4 does not run: exit status 1",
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
	name: "Releases link — opens Update page with Newer release v0.14.4",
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
