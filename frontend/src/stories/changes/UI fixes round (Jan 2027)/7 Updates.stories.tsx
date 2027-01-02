import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { waitForTestId } from "../../../storybook/play";
import { settingsRoute, W10_WORKSPACE, w10Fixture } from "../../screens/updateStoryData";
import { settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/7 Updates",
	component: App,
	decorators: withMocks({ plainReleases: true }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Releases: Story = {
	name: "7.1 Releases button without description",
	parameters: {
		storybook: {
			fixture: w10Fixture({}),
			route: settingsRoute("updates"),
			workspace: W10_WORKSPACE,
		},
	},
	play: async () => {
		const button = await waitForTestId("open-releases");
		await settle();
		button.scrollIntoView({ block: "end" });
	},
};
