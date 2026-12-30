import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";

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
