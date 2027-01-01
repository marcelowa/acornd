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

// The compact sessions screen has no status on its switcher, so the play only opens the rail's.
const play: Story["play"] = async ({ globals }) => {
	if (globals.layout === "compact") return;
	await waitForTestId("workspace-switcher");
};

export const Ready: Story = {
	name: "Rail workspace: Ready — green icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("ready") } },
	play,
};

export const Stopped: Story = {
	name: "Rail workspace: Stopped — grey icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("stopped") } },
	play,
};

export const Opening: Story = {
	name: "Rail workspace: Opening — amber icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("opening") } },
	play,
};

export const Failed: Story = {
	name: "Rail workspace: Failed — red icon",
	parameters: { storybook: { fixture: workspaceButtonFixture("failed") } },
	play,
};

export const LongName: Story = {
	name: "Rail workspace: Long name — truncated",
	parameters: {
		storybook: {
			fixture: workspaceButtonFixture("ready", "Marketing and research shared workspace"),
		},
	},
	play,
};
