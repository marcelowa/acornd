import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import { groupedRailFixture } from "../../screens/Console/consoleStoryData";
import { showSessionList } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/1 Rails",
	component: App,
	decorators: withMocks({}),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoCost: Story = {
	name: "1.1 Session list without cost",
	parameters: { storybook: { fixture: groupedRailFixture } },
	play: async () => {
		await showSessionList();
		await waitForTestId("conversation-4");
	},
};

export const ArchiveMenu: Story = {
	name: "1.2a Session menu: Archive",
	parameters: { storybook: { fixture: groupedRailFixture } },
	play: async () => {
		await showSessionList();
		await clickTestId("session-menu-4");
	},
};

export const ArchivedList: Story = {
	name: "1.2b Archived filter on: Unarchive",
	parameters: { storybook: { fixture: "console-hidden", workspace: "home" } },
	play: async () => {
		await showSessionList();
		await clickTestId("hidden-filter");
		await waitForTestId("hidden-7");
	},
};

export const ArchivedEmpty: Story = {
	name: "1.2c Archived filter on: No archived sessions",
	parameters: { storybook: { fixture: "console-default", workspace: "home" } },
	play: async () => {
		await showSessionList();
		await clickTestId("hidden-filter");
		await waitForTestId("empty-hidden");
	},
};

export const PaletteEntry: Story = {
	name: "1.2d Command palette: Archive session (wide only)",
	globals: { layout: "wide" },
	parameters: { storybook: { fixture: "console-default", workspace: "home" } },
	play: async () => {
		await waitForTestId("entry-1");
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
		);
	},
};

export const ShortcutsEntry: Story = {
	name: "1.2e Keyboard shortcuts: Archive (wide only)",
	globals: { layout: "wide" },
	parameters: { storybook: { fixture: "console-default", workspace: "home" } },
	play: async () => {
		await waitForTestId("entry-1");
		window.dispatchEvent(
			new KeyboardEvent("keydown", { key: "/", metaKey: true, bubbles: true }),
		);
	},
};
