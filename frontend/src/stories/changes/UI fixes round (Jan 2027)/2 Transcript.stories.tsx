import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { waitForTestId } from "../../../storybook/play";
import { phone } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/2 Transcript",
	component: App,
	decorators: withMocks({ fullInspector: true }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InspectorFull: Story = {
	name: "2.1 Inspector fills the phone screen",
	globals: phone,
	parameters: {
		storybook: { fixture: "console-default", route: "/inspector", workspace: "home" },
	},
	play: async () => {
		await waitForTestId("inspector-sheet");
	},
};
