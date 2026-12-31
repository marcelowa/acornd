import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { consoleFixture } from "../../../storybook/fixtures";

const meta = {
	title: "Features/Shortcuts",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ShortcutsSheet: Story = {
	name: "Shortcuts: Sheet — Sessions, Composer and Windows",
	parameters: {
		storybook: {
			fixture: consoleFixture(),
			route: "/",
			query: { shortcuts: "1" },
			workspace: "home",
		},
	},
};
