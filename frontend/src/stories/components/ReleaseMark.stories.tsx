import type { Meta, StoryObj } from "@storybook/react-vite";
import { ReleaseMark } from "../../components/ReleaseMark";
import { defaultSlice8UpdateStatus } from "../../storybook/fakeGateway";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/ReleaseMark",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ReleaseMarkAvailable: Story = {
	name: "Available: update available v0.14.4",
	render: () => (
		<Stage>
			<div className="row">
				<ReleaseMark status={defaultSlice8UpdateStatus} onOpen={() => undefined} />
			</div>
		</Stage>
	),
};

export const ReleaseMarkNoVersion: Story = {
	name: "No version: update available, no version",
	render: () => (
		<Stage>
			<div className="row">
				<ReleaseMark
					status={{ ...defaultSlice8UpdateStatus, latest: "" }}
					onOpen={() => undefined}
				/>
			</div>
		</Stage>
	),
};

export const ReleaseMarkRestart: Story = {
	name: "Restart: Restart required",
	render: () => (
		<Stage>
			<div className="row">
				<ReleaseMark
					status={{ ...defaultSlice8UpdateStatus, restartRequired: true }}
					onOpen={() => undefined}
				/>
			</div>
		</Stage>
	),
};
