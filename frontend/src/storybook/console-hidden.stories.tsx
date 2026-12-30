import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import { clickTestId, waitForAnyTestId, waitForTestId } from "./play";

const meta = {
	title: "Screens/Console/Hidden session",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const RailHidesSession: Story = {
	name: "Rail hides session — Hidden 1, no hidden row",
	parameters: { storybook: { fixture: "console-hidden", workspace: "home" } },
};

export const FilterOn: Story = {
	name: "Filter on — hidden row and Restore",
	parameters: { storybook: { fixture: "console-hidden", workspace: "home" } },
	play: async () => {
		// Wait for the loaded workspace before opening the filter, or the workspace switch resets it.
		const base = await waitForAnyTestId(["empty-sessions", "compact-sessions"]);
		if (base.dataset.testid === "compact-sessions") await clickTestId("compact-sessions");
		await clickTestId("hidden-filter");
		await waitForTestId("hidden-7");
	},
};
