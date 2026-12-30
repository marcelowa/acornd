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

export const Default: Story = {
	name: "Default",
	parameters: { consoleFrame: "default" },
};

export const Empty: Story = {
	name: "Empty",
	parameters: { consoleFrame: "empty" },
};

export const Opening: Story = {
	name: "Opening",
	parameters: { consoleFrame: "opening" },
};

export const Offline: Story = {
	name: "Offline",
	parameters: { consoleFrame: "offline" },
};

export const HiddenSession: Story = {
	name: "Hidden session",
	parameters: { consoleFrame: "hidden" },
};
