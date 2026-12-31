import type { Meta, StoryObj } from "@storybook/react-vite";
import { StaticChip } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/StaticChip",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const StaticChipPlain: Story = {
	name: "Plain: inherits install",
	render: () => (
		<Stage>
			<div className="row">
				<StaticChip>inherits install</StaticChip>
			</div>
		</Stage>
	),
};

export const StaticChipMono: Story = {
	name: "Mono: pinned",
	render: () => (
		<Stage>
			<div className="row">
				<StaticChip mono>pinned</StaticChip>
			</div>
		</Stage>
	),
};
