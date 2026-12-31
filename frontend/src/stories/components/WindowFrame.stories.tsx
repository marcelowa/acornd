import type { Meta, StoryObj } from "@storybook/react-vite";
import { WindowFrame } from "../../components/WindowFrame";

const meta = {
	title: "Components/WindowFrame",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const WindowFrameUnscoped: Story = {
	name: "Unscoped: title without gateway scope",
	render: () => (
		<WindowFrame title="Settings" scoped={false}>
			<div className="pane-b" />
		</WindowFrame>
	),
};

export const WindowFrameScoped: Story = {
	name: "Scoped: gateway-scoped title",
	render: () => (
		<WindowFrame title="Settings">
			<div className="pane-b" />
		</WindowFrame>
	),
};

export const WindowFrameClose: Story = {
	name: "Close: close button",
	render: () => (
		<WindowFrame title="Settings" onClose={() => undefined}>
			<div className="pane-b" />
		</WindowFrame>
	),
};
