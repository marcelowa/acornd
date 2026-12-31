import type { Meta, StoryObj } from "@storybook/react-vite";
import { Section } from "../../components/primitives";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/Section",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const SectionRun: Story = {
	name: "Run heading and rows",
	render: () => (
		<Stage>
			<div className="card">
				<Section title="Run">
					<div className="kv">
						<span className="k">state</span>
						<span className="v strong">running</span>
					</div>
					<div className="kv">
						<span className="k">model</span>
						<span className="v">anthropic/claude-sonnet-5-5</span>
					</div>
					<div className="kv">
						<span className="k">thinking</span>
						<span className="v">high</span>
					</div>
				</Section>
			</div>
		</Stage>
	),
};
