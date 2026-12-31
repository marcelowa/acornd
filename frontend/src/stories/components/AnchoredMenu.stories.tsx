import type { Meta, StoryObj } from "@storybook/react-vite";
import { useLayoutEffect, useRef, useState } from "react";
import { AnchoredMenu } from "../../compact/AnchoredMenu";
import type { AnchorRect } from "../../lib/anchor";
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

function AnchoredMenuStory({ placement }: { placement: "below" | "above" }) {
	const stageRef = useRef<HTMLDivElement>(null);
	const [anchor, setAnchor] = useState<AnchorRect | null>(null);

	useLayoutEffect(() => {
		const update = (): void => {
			const rect = stageRef.current?.getBoundingClientRect();
			if (rect === undefined) return;
			const top = placement === "below" ? 40 : rect.height - 40;
			const bottom = placement === "below" ? 80 : rect.height;
			setAnchor({
				left: rect.left + 300,
				right: rect.left + 344,
				top: rect.top + top,
				bottom: rect.top + bottom,
			});
		};
		update();
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, [placement]);

	return (
		<CompactStage>
			<div ref={stageRef} style={{ position: "absolute", inset: 0, pointerEvents: "none" }} />
			{anchor === null ? null : (
				<AnchoredMenu
					anchor={anchor}
					label="Session actions"
					testId="session-menu-sheet"
					onClose={() => undefined}
				>
					<SessionMenuRows />
				</AnchoredMenu>
			)}
		</CompactStage>
	);
}

export const AnchoredMenuBelow: Story = {
	name: "Below: opens below anchor",
	render: () => <AnchoredMenuStory placement="below" />,
};

export const AnchoredMenuAbove: Story = {
	name: "Above: opens above anchor",
	render: () => <AnchoredMenuStory placement="above" />,
};
