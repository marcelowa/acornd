import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { groupedRailFixture, globalValue, railMarksFixture } from "./consoleStoryData";
import { clickTestId, waitForAnyTestId, waitForTestId } from "../../../storybook/play";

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

export const RailGrouped: Story = {
	name: "Rail: Grouped — Today, Yesterday, This week, Older",
	parameters: { storybook: { fixture: groupedRailFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
		}
		await waitForTestId("conversation-4");
	},
};

export const RailMarks: Story = {
	name: "Rail: Marks — running, unread, stale and subagent rows",
	parameters: { storybook: { fixture: railMarksFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
		}
		await waitForTestId("conversation-5");
	},
};

export const RailResized: Story = {
	name: "Rail: Resized — wider session list",
	parameters: {
		storybook: {
			fixture: "console-default",
			storage: { "acornd.ui.railWidth": 420 },
		},
	},
};

export const Closed: Story = {
	name: "Rail: Closed — session exists, only expand control",
	parameters: {
		storybook: {
			fixture: "console-default",
			workspace: "home",
			storage: { "acornd.ui.railCollapsed": true },
		},
	},
};

export const RailHidesSession: Story = {
	name: "Rail: Archived session — Archived 1, no archived row",
	parameters: { storybook: { fixture: "console-hidden", workspace: "home" } },
};

export const FilterOn: Story = {
	name: "Rail: Archived filter on — archived row and Unarchive",
	parameters: { storybook: { fixture: "console-hidden", workspace: "home" } },
	play: async () => {
		// Wait for the loaded workspace before opening the filter, or the workspace switch resets it.
		const base = await waitForAnyTestId(["empty-sessions", "compact-sessions"]);
		if (base.dataset.testid === "compact-sessions") await clickTestId("compact-sessions");
		await clickTestId("hidden-filter");
		await waitForTestId("hidden-7");
	},
};
