import type { Meta, StoryObj } from "@storybook/react-vite";
import { Chip } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Chip",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChipDefault: Story = {
	name: "General: with tri indicator",
	render: () => (
		<Stage>
			<div className="row">
				<Chip>general</Chip>
			</div>
		</Stage>
	),
};

export const ChipMono: Story = {
	name: "Mono: claude-sonnet-5-5",
	render: () => (
		<Stage>
			<div className="row">
				<Chip mono>claude-sonnet-5-5</Chip>
			</div>
		</Stage>
	),
};

export const ChipDisabled: Story = {
	name: "Disabled: general",
	render: () => (
		<Stage>
			<div className="row">
				<Chip disabled>general</Chip>
			</div>
		</Stage>
	),
};
