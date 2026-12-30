import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";

/**
 * Proposed console/shell mock states live here while a change is under review; shipped states
 * live under Screens. Both render the app's real screen components with the fake bridge.
 */
const meta = {
	title: "Changes/Console",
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
