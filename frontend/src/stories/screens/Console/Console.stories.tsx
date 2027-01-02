import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	blockedComposerFixture,
	connectingFixture,
	conversationErrorFixture,
	gatewayStateFixture,
	globalValue,
	noGatewayFixture,
	releaseFixture,
	singleOriginFixture,
	streamErrorFixture,
	waitForButtonDisabled,
	waitForText,
	workspaceErrorFixture,
} from "./consoleStoryData";
import { clickTestId, waitForTestId } from "../../../storybook/play";

const meta = {
	title: "Screens/Console",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SessionOpen: Story = {
	name: "Session open — transcript and composer",
	parameters: { storybook: { fixture: "console-default" } },
};

export const EmptySessions: Story = {
	name: "Sessions empty — No sessions yet",
	parameters: { storybook: { fixture: "console-empty" } },
};

export const Opening: Story = {
	name: "Workspace opening — attaching",
	parameters: { storybook: { fixture: "console-opening" } },
};

export const Offline: Story = {
	name: "Gateway offline — No answer, Retry and Gateways…",
	parameters: { storybook: { fixture: "console-offline" } },
};

export const NoGateway: Story = {
	name: "No gateway",
	parameters: { storybook: { fixture: noGatewayFixture() } },
	play: async () => {
		await waitForText("gateway-state", "No gateway");
	},
};

export const Connecting: Story = {
	name: "Connecting to gateway: GET /api/session",
	parameters: { storybook: { fixture: connectingFixture() } },
	play: async ({ globals }) => {
		const host = globalValue(globals, "host", "desktop");
		const layout = globalValue(globals, "layout", "wide");
		if (host !== "desktop") {
			await waitForText("gateway-state", "Connecting to");
			return;
		}
		if (layout === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
			await clickTestId("settings-open");
			await clickTestId("settings-gateways");
			await waitForTestId("gateways");
			await clickTestId("gateway-row-home");
			await clickTestId("gateway-switch");
			const back = document.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
			if (back === null) throw new Error("missing Back control");
			back.click();
			await waitForTestId("settings");
			const leave = document.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
			if (leave === null) throw new Error("missing Back control");
			leave.click();
			await clickTestId("compact-sessions-close");
			await waitForText("gateway-state", "Connecting to");
			return;
		}
		await waitForTestId("workspace-switcher");
		await clickTestId("gateway-switcher");
		await clickTestId("gateway-option-home");
		await waitForText("gateway-state", "Connecting to");
	},
};

export const Unauthorized: Story = {
	name: "Gateway unauthorized: Token rejected",
	parameters: { storybook: { fixture: gatewayStateFixture("unauthorized") } },
	play: async () => {
		await waitForText("gateway-state", "Token rejected");
	},
};

export const WorkspaceError: Story = {
	name: "Workspace error: gateway is offline, Retry",
	parameters: { storybook: { fixture: workspaceErrorFixture } },
	play: async () => {
		await waitForText("workspace-error", "gateway is offline");
	},
};

export const StreamError: Story = {
	name: "Stream error: gateway stream failed, Reconnecting… and Retry",
	parameters: { storybook: { fixture: streamErrorFixture } },
	play: async () => {
		await waitForText("stream-state", "Reconnecting…");
	},
};

export const ConversationError: Story = {
	name: "Conversation error: gateway: could not select conversation, Dismiss",
	parameters: { storybook: { fixture: conversationErrorFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await clickTestId("compact-sessions");
		}
		await clickTestId("conversation-2");
		await waitForText("conversation-error", "gateway: could not select conversation");
	},
};

export const HiddenFilterEmpty: Story = {
	name: "Filter empty: No archived sessions",
	parameters: { storybook: { fixture: "console-empty" } },
	play: async ({ globals }) => {
		await waitForTestId("empty-console");
		if (globalValue(globals, "layout", "wide") === "compact") {
			await clickTestId("compact-sessions");
		}
		await clickTestId("hidden-filter");
		await waitForText("empty-hidden", "No archived sessions");
	},
};

export const NoProvider: Story = {
	name: "Composer blocked: No provider connected",
	parameters: { storybook: { fixture: blockedComposerFixture("no-provider") } },
	play: async () => {
		await waitForText("composer-blocked", "No provider connected");
	},
};

export const NoModel: Story = {
	name: "Composer blocked: No model allowed",
	parameters: { storybook: { fixture: blockedComposerFixture("no-model") } },
	play: async () => {
		await waitForText("composer-blocked", "No model allowed");
	},
};

export const WorkspaceSwitcher: Story = {
	name: "Workspace switcher: Home, New workspace…, Manage workspaces…",
	parameters: { storybook: { fixture: "console-default" } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		await waitForText("conversation-7", "First");
		await clickTestId("workspace-switcher");
		await waitForText("workspace-popover", "Manage workspaces…");
	},
};

export const GatewaySwitcher: Story = {
	name: "Gateway switcher: coding, home, studio and actions",
	parameters: { storybook: { fixture: "console-default" } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		// Single-origin web keeps the switcher disabled; GatewaySingleOrigin shows that state.
		if (globalValue(globals, "host", "desktop") === "web") {
			await waitForButtonDisabled("gateway-switcher", true);
			return;
		}
		const switcher = await waitForButtonDisabled("gateway-switcher", false);
		switcher.click();
		await waitForText("gateway-popover", "Manage gateways…");
	},
};

export const GatewaySingleOrigin: Story = {
	name: "Gateway switcher: Single-origin, disabled",
	parameters: { storybook: { fixture: singleOriginFixture() } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		await waitForButtonDisabled("gateway-switcher", true);
		await waitForText("gateway-switcher", "coding");
	},
};

export const ReleaseAvailable: Story = {
	name: "Release mark: 1.1.0 available",
	parameters: { storybook: { fixture: releaseFixture(false) } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") return;
		await waitForText("release-mark", "1.1.0");
	},
};

export const ReleaseRestart: Story = {
	name: "Release mark: Restart pending",
	parameters: { storybook: { fixture: releaseFixture(true) } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") return;
		await waitForText("release-mark", "Restart");
	},
};
