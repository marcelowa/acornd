import type { Meta, StoryObj } from "@storybook/react-vite";
import { ScreenHeader } from "../../compact/ScreenHeader";
import { KebabIcon } from "../../components/icons";
import { CompactStage } from "./storyStage";

const meta = {
	title: "Components/ScreenHeader",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ScreenHeaderTitle: Story = {
	name: "Title: title and back button",
	render: () => (
		<CompactStage>
			<div className="compact-screen">
				<ScreenHeader title="Gateways" onBack={() => undefined} />
			</div>
		</CompactStage>
	),
};

export const ScreenHeaderSubtitle: Story = {
	name: "Subtitle: subtitle all workspaces",
	render: () => (
		<CompactStage>
			<div className="compact-screen">
				<ScreenHeader title="Runs" subtitle="all workspaces" onBack={() => undefined} />
			</div>
		</CompactStage>
	),
};

export const ScreenHeaderRight: Story = {
	name: "Right: right control",
	render: () => (
		<CompactStage>
			<div className="compact-screen">
				<ScreenHeader
					title="Gateways"
					onBack={() => undefined}
					right={
						<button type="button" className="micon" aria-label="Session menu">
							<KebabIcon />
						</button>
					}
				/>
			</div>
		</CompactStage>
	),
};
