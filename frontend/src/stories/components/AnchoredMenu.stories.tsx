import type { Meta, StoryObj } from "@storybook/react-vite";
import { AnchoredMenu } from "../../compact/AnchoredMenu";
import { normalizeStoryGlobals } from "../../storybook/installStory";
import { CompactStage } from "./storyStage";

const meta = {
	title: "Components/AnchoredMenu",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SessionMenuRows() {
	return (
		<>
			<div className="mcontext-head">First</div>
			<button type="button" role="menuitem" className="mcontext-row">
				<span>Rename</span>
			</button>
			<button type="button" role="menuitem" className="mcontext-row">
				<span>Compact…</span>
			</button>
			<button type="button" role="menuitem" className="mcontext-row">
				<span>Secrets</span>
			</button>
			<button type="button" role="menuitem" className="mcontext-row">
				<span>Hide</span>
			</button>
		</>
	);
}

export const AnchoredMenuBelow: Story = {
	name: "Below: opens below anchor",
	render: () => (
		<CompactStage>
			<AnchoredMenu
				anchor={{ left: 300, right: 344, top: 40, bottom: 80 }}
				label="Session actions"
				testId="session-menu-sheet"
				onClose={() => undefined}
			>
				<SessionMenuRows />
			</AnchoredMenu>
		</CompactStage>
	),
};

export const AnchoredMenuAbove: Story = {
	name: "Above: opens above anchor",
	render: (_args, context) => {
		const layout = normalizeStoryGlobals(context.globals).layout;
		const anchor = {
			left: 300,
			right: 344,
			top: layout === "compact" ? 740 : window.innerHeight - 40,
			bottom: window.innerHeight,
		};
		return (
			<CompactStage>
				<AnchoredMenu
					anchor={anchor}
					label="Session actions"
					testId="session-menu-sheet"
					onClose={() => undefined}
				>
					<SessionMenuRows />
				</AnchoredMenu>
			</CompactStage>
		);
	},
};
