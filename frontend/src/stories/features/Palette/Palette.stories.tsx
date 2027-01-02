import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { findTestId, waitForTestId } from "../../../storybook/play";
import {
	HOME_WORKSPACE,
	homeFixture,
	paletteDisabledFixture,
	setPaletteQuery,
	twoWorkspacesFixture,
	waitForCondition,
	waitForPaletteOrCompact,
} from "./paletteStoryData";

const meta = {
	title: "Features/Palette",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PaletteGrouped: Story = {
	name: "Palette: Grouped sessions and actions",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
	},
};

const twoWorkspaces = {
	storybook: {
		fixture: twoWorkspacesFixture(),
		route: "/",
		query: { palette: "1" },
		workspace: HOME_WORKSPACE,
	},
};

export const PaletteAllSessions: Story = {
	name: "Palette: Every session of the open workspace",
	parameters: twoWorkspaces,
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-10");
	},
};

export const PaletteWorkspaces: Story = {
	name: "Palette: Two workspaces, the open one checked",
	parameters: twoWorkspaces,
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-ws-site");
		await waitForTestId("palette-item-session-10");
		const list = palette.querySelector(".pl");
		if (list !== null) list.scrollTop = list.scrollHeight;
	},
};

export const PaletteFiltered: Story = {
	name: "Palette: Filtered matches for First",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
		setPaletteQuery("First");
		await waitForCondition(
			() => document.querySelectorAll(".palette .pi-row").length === 1,
			"palette did not filter to one session",
		);
	},
};

export const PaletteNoMatches: Story = {
	name: "Palette: No matches",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
		setPaletteQuery("zzz");
		await waitForCondition(
			() => (palette.textContent ?? "").includes("No matches"),
			"palette did not show No matches",
		);
	},
};

export const PaletteNoShortcutHints: Story = {
	name: "Palette: No ⌘K or footer hints",
	parameters: {
		storybook: {
			fixture: homeFixture(undefined, { capabilities: { shortcuts: false } }),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForCondition(
			() =>
				palette.querySelector(".pf") === null &&
				palette.querySelector(".pi > .mono") === null,
			"palette still showed shortcut hints",
		);
	},
};

export const PaletteDisabledItems: Story = {
	name: "Palette: New session, Archive and Stop run disabled",
	parameters: {
		storybook: {
			fixture: paletteDisabledFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-action-new");
		await waitForCondition(() => {
			const newSession = findTestId("palette-item-action-new");
			const hide = findTestId("palette-item-action-hide");
			const stop = findTestId("palette-item-action-stop");
			return (
				newSession instanceof HTMLButtonElement &&
				newSession.disabled &&
				hide instanceof HTMLButtonElement &&
				hide.disabled &&
				stop instanceof HTMLButtonElement &&
				stop.disabled
			);
		}, "palette disabled actions were not disabled");
	},
};

// The sheet only opens on a desktop host with keyboard shortcuts enabled (mouse input, wide shell).
