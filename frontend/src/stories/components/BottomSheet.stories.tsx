import type { Meta, StoryObj } from "@storybook/react-vite";
import { BottomSheet } from "../../compact/BottomSheet";
import { RealInspector } from "../../inspector/RealInspector";
import { deriveInspector } from "../../inspector/inspectorData";
import { CompactStage } from "./storyStage";

const meta = {
	title: "Components/BottomSheet",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const inspectorData = deriveInspector({
	run: {
		running: true,
		model: "anthropic/claude-sonnet-5-5",
		thinking: "high",
		queued: 0,
		workspaceEngine: "bwrap",
		workerUp: true,
	},
	usage: { tokens: 10, cost: 0.5 },
	session: { children: ["8"], queued: 0 },
});

export const BottomSheetDefault: Story = {
	name: "Standard sheet: Rename session",
	render: () => (
		<CompactStage>
			<BottomSheet title="Rename session" testId="rename-sheet" onClose={() => undefined}>
				<div className="msheet-form">
					<div className="msheet-field">
						<label htmlFor="components-rename-title">Title</label>
						<input
							id="components-rename-title"
							className="msheet-input"
							defaultValue="First"
						/>
					</div>
				</div>
			</BottomSheet>
		</CompactStage>
	),
};

export const BottomSheetTall: Story = {
	name: "Tall sheet: Inspector",
	render: () => (
		<CompactStage>
			<BottomSheet title="Inspector" testId="inspector-sheet" tall onClose={() => undefined}>
				<RealInspector data={inspectorData} />
			</BottomSheet>
		</CompactStage>
	),
};

export const BottomSheetFooter: Story = {
	name: "Footer actions: Cancel and Save",
	render: () => (
		<CompactStage>
			<BottomSheet
				title="Rename session"
				testId="rename-sheet"
				onClose={() => undefined}
				footer={
					<>
						<span className="spacer" />
						<button type="button" className="mbtn small">
							Cancel
						</button>
						<button type="button" className="mbtn small primary">
							Save
						</button>
					</>
				}
			>
				<div className="msheet-form">
					<div className="msheet-field">
						<label htmlFor="components-rename-footer-title">Title</label>
						<input
							id="components-rename-footer-title"
							className="msheet-input"
							defaultValue="First"
						/>
					</div>
				</div>
			</BottomSheet>
		</CompactStage>
	),
};
