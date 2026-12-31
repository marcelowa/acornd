import type { Meta, StoryObj } from "@storybook/react-vite";
import { Tag } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Tag",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TagDefault: Story = {
	name: "Neutral: personal",
	render: () => (
		<Stage>
			<div className="row">
				<Tag>personal</Tag>
			</div>
		</Stage>
	),
};

export const TagOk: Story = {
	name: "Ok: ready",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="ok">ready</Tag>
			</div>
		</Stage>
	),
};

export const TagWarn: Story = {
	name: "Warn: opening",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="warn">opening</Tag>
			</div>
		</Stage>
	),
};

export const TagMute: Story = {
	name: "Mute: read-only",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="mute">read-only</Tag>
			</div>
		</Stage>
	),
};
