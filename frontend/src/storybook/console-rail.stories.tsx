import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";

const meta = {
	title: "Screens/Console/Rail",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
	name: "Closed — session exists, only expand control",
	parameters: {
		storybook: {
			fixture: "console-default",
			workspace: "home",
			storage: { "acornd.ui.railCollapsed": true },
		},
	},
};
