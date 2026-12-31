import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { RemoteStatus } from "../../../bridge";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { findTestId, waitForTestId } from "../../../storybook/play";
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
} from "../updateStoryData";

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
	title: "Screens/Settings/Remote",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const RemoteLoading: Story = {
	name: "Remote: Loading — skeleton",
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
	name: "Remote: Error — gateway: remote status failed: 502, Retry",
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
	name: "Remote: Action error — gateway: token cannot list zones, Dismiss",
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
	name: "Remote: Not configured — steps, Waiting for the tunnel to be made",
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
	name: "Remote: Token preview — zone acornd.app",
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
	name: "Remote: Apply error — gateway: creating tunnel failed: 502",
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
	name: "Remote: Applying — Making it…",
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
	name: "Remote: Configured, no restart needed — status fields and steps",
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
	name: "Remote: Restart required — Turn it on",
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
	name: "Remote: Restarting — Restarting… tag, no Turn it on button",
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
	name: "Remote: Check ok — answers as acornd, status 200",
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
	name: "Remote: Check failed — redirects to Cloudflare Access, not acornd",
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
