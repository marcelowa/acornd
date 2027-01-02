import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { workspaceButtonFixture } from "./consoleStoryData";
import { waitForTestId } from "../../../storybook/play";

const meta = {
	title: "Screens/Console/WorkspaceStatus",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

// Compact shows the workspace in the console header, so only wide has something to wait for.
const play: Story["play"] = async ({ globals }) => {
	if (globals.layout === "compact") return;
	await waitForTestId("workspace-switcher");
};

export const Ready: Story = {
	name: "Workspace: Ready — green icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("ready") } },
	play,
};

export const Stopped: Story = {
	name: "Workspace: Stopped — grey icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("stopped") } },
	play,
};

export const Opening: Story = {
	name: "Workspace: Opening — amber icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("opening") } },
	play,
};

export const Failed: Story = {
	name: "Workspace: Failed — red icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("failed") } },
	play,
};

export const LongName: Story = {
	name: "Workspace: Long name — truncated",
	parameters: {
		storybook: {
			fixture: workspaceButtonFixture("ready", "Marketing and research shared workspace"),
		},
	},
	play,
};
