import type { Meta, StoryObj } from "@storybook/react-vite";
import { CopyButton } from "../../components/CopyButton";
import { clickTestId } from "../../storybook/play";
import { Stage } from "./storyStage";

const meta = {
	title: "Components/CopyButton",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function waitUntil(check: () => boolean, message: string): Promise<void> {
	const deadline = Date.now() + 3000;
	return new Promise((resolve, reject) => {
		const probe = (): void => {
			if (check()) {
				resolve();
				return;
			}
			if (Date.now() >= deadline) {
				reject(new Error(message));
				return;
			}
			window.setTimeout(probe, 10);
		};
		probe();
	});
}

export const CopyButtonIdle: Story = {
	name: "Idle: Copy link",
	render: () => (
		<Stage>
			<div className="row">
				<CopyButton value="/invite#ABCDEFGH23456789" label="Copy link" testId="copy-link" />
			</div>
		</Stage>
	),
};

export const CopyButtonCopied: Story = {
	name: "Copied after click",
	render: () => (
		<Stage>
			<div className="row">
				<CopyButton value="/invite#ABCDEFGH23456789" label="Copy link" testId="copy-link" />
			</div>
		</Stage>
	),
	play: async () => {
		const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async () => undefined },
		});
		const originalSetTimeout = window.setTimeout;
		// Keep the displayed Copied state visible after the click; node types add a promisify overload.
		const patched = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
			if (timeout === 1200) return 0;
			return Reflect.apply(originalSetTimeout, window, [handler, timeout, ...args]) as number;
		}) as typeof window.setTimeout;
		window.setTimeout = patched;
		try {
			await clickTestId("copy-link");
			await waitUntil(
				() => document.querySelector('[data-testid="copy-link"]')?.textContent === "Copied",
				"CopyButton did not show Copied",
			);
		} finally {
			window.setTimeout = originalSetTimeout;
			if (previous !== undefined) {
				Object.defineProperty(navigator, "clipboard", previous);
			} else {
				Reflect.deleteProperty(navigator, "clipboard");
			}
		}
	},
};
