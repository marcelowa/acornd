import type { Meta, StoryObj } from "@storybook/react-vite";
import { Kbd } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Kbd",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const KbdSlash: Story = {
	name: "Slash command key",
	render: () => (
		<Stage>
			<div className="row">
				<Kbd>/</Kbd>
			</div>
		</Stage>
	),
};
