import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { OnboardingStep } from "../../../onboardingData";
import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	fillField,
	holdBridgeMethod,
	onboardingFixture,
	prepareRemoteApply,
	waitForGone,
	waitForText,
	waitForTextInPage,
	waitForValue,
} from "./onboardingStoryData";

const meta = {
	title: "Screens/Onboarding/Remote",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function at(step: OnboardingStep, fixture: FakeGatewayOptions) {
	return { storybook: { fixture, route: `/setup/${step}` } };
}

export const RemoteLoading: Story = {
	name: "Remote: Loading — Loading…",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: { status: { configured: false } },
			overrides: { remoteStatus: { gate: "remote-loading" } },
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-loading");
	},
};

export const RemoteForm: Story = {
	name: "Remote: Form — Connect your Cloudflare account",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await waitForTestId("onboarding-remote-token");
		await waitForGone("onboarding-remote-loading");
		await waitForTextInPage("Connect your Cloudflare account");
	},
};

export const RemotePreview: Story = {
	name: "Remote: Preview — acornd.app zone, Answers at console.acornd.app",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await fillField("onboarding-remote-token", "cf-token");
		await clickTestId("onboarding-remote-preview");
		await waitForValue("onboarding-remote-zone", "acornd.app");
		await fillField("onboarding-remote-hostname", "console");
		await waitForText("onboarding-remote-answer", "Answers at console.acornd.app");
	},
};

export const RemotePreviewError: Story = {
	name: "Remote: Preview error — Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: { configured: false },
				previewError: "Cloudflare said: token lacks Account · Cloudflare Tunnel · Edit",
			},
		}),
	),
	play: async () => {
		await fillField("onboarding-remote-token", "bad-token");
		await clickTestId("onboarding-remote-preview");
		await waitForText("onboarding-remote-error", "Cloudflare said: token lacks Account");
	},
};

export const RemoteApplyError: Story = {
	name: "Remote: Apply error — gateway: creating tunnel failed: 502",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: { configured: false },
				applyError: "gateway: creating tunnel failed: 502",
			},
		}),
	),
	play: async () => {
		await prepareRemoteApply();
		await clickTestId("onboarding-remote-apply");
		await waitForText("onboarding-remote-error", "gateway: creating tunnel failed: 502");
	},
};

export const RemoteApplyBusy: Story = {
	name: "Remote: Apply busy — Making it…",
	parameters: at("remote", onboardingFixture({ remote: { status: { configured: false } } })),
	play: async () => {
		await prepareRemoteApply();
		holdBridgeMethod("remoteApply");
		await clickTestId("onboarding-remote-apply");
		await waitForText("onboarding-remote-apply", "Making it…");
	},
};

export const RemoteConfigured: Story = {
	name: "Remote: Configured — console.acornd.app, the tunnel is connected",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-continue");
		await waitForTextInPage("the tunnel is connected");
	},
};

export const RemoteRestartRequired: Story = {
	name: "Remote: Restart required — Turn it on",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "starting",
					restartRequired: true,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-enable");
		await waitForTextInPage("Turn it on");
	},
};

export const RemoteRestarting: Story = {
	name: "Remote: Restarting — Restarting…",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "starting",
					restartRequired: true,
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-enable");
		await clickTestId("onboarding-remote-enable");
		await waitForTestId("onboarding-remote-restarting");
		await waitForText("onboarding-remote-restarting", "Restarting…");
	},
};

export const RemoteCheckOk: Story = {
	name: "Remote: Check ok — answers as acornd, status 200",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
				check: {
					ok: true,
					status: 200,
					detail: "the hostname answers as this acornd",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-check");
		await clickTestId("onboarding-remote-check");
		await waitForTestId("onboarding-remote-check-result");
		await waitForText("onboarding-remote-check-result", "answers as acornd");
	},
};

export const RemoteCheckFailed: Story = {
	name: "Remote: Check failed — not acornd, status 302",
	parameters: at(
		"remote",
		onboardingFixture({
			remote: {
				status: {
					configured: true,
					hostname: "console.acornd.app",
					tunnel: "connected",
					restartRequired: false,
				},
				check: {
					ok: false,
					status: 302,
					detail: "the hostname still redirects to Cloudflare Access",
				},
			},
		}),
	),
	play: async () => {
		await waitForTestId("onboarding-remote-check");
		await clickTestId("onboarding-remote-check");
		await waitForTestId("onboarding-remote-check-result");
		await waitForText("onboarding-remote-check-result", "not acornd");
	},
};
