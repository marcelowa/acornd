import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dot } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Dot",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const DotOk: Story = {
	name: "Ok",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="ok" />
			</div>
		</Stage>
	),
};

export const DotRun: Story = {
	name: "Run",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="run" />
			</div>
		</Stage>
	),
};

export const DotWarn: Story = {
	name: "Warn",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="warn" />
			</div>
		</Stage>
	),
};

export const DotErr: Story = {
	name: "Error",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="err" />
			</div>
		</Stage>
	),
};

export const DotIdle: Story = {
	name: "Idle",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="idle" />
			</div>
		</Stage>
	),
};

export const DotStale: Story = {
	name: "Stale",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="stale" />
			</div>
		</Stage>
	),
};

export const DotUnread: Story = {
	name: "Unread",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="unread" />
			</div>
		</Stage>
	),
};
