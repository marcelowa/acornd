import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	composerFixture,
	openPicker,
	waitForConsole,
} from "../../features/Composer/composerFixture";
import { waitForTestId } from "../../../storybook/play";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/3 Composer",
	component: App,
	decorators: withMocks({ pickerClose: true }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const parameters = { storybook: { fixture: composerFixture(), workspace: "home" } };

export const ModelPicker: Story = {
	name: "3.1a Model and effort picker with close (on a phone: agent, model and effort)",
	parameters,
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForTestId("picker-close");
	},
};

export const AgentPicker: Story = {
	name: "3.1b Agent picker with close (wide)",
	globals: { layout: "wide" },
	parameters,
	play: async () => {
		await waitForConsole();
		await openPicker("agent");
		await waitForTestId("picker-close");
	},
};
