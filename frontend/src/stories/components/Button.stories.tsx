import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Button",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ButtonDefault: Story = {
	name: "Secondary",
	render: () => (
		<Stage>
			<div className="row">
				<Button>Copy</Button>
			</div>
		</Stage>
	),
};

export const ButtonPrimary: Story = {
	name: "Primary",
	render: () => (
		<Stage>
			<div className="row">
				<Button variant="primary">Send</Button>
			</div>
		</Stage>
	),
};

export const ButtonGhost: Story = {
	name: "Ghost",
	render: () => (
		<Stage>
			<div className="row">
				<Button variant="ghost">Cancel</Button>
			</div>
		</Stage>
	),
};

export const ButtonDisabled: Story = {
	name: "Disabled",
	render: () => (
		<Stage>
			<div className="row">
				<Button disabled>Continue</Button>
			</div>
		</Stage>
	),
};
