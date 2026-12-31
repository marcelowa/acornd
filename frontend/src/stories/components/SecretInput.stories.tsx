import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState } from "react";
import { SecretInput } from "../../components/SecretInput";
import { Stage } from "./storyStage";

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

const meta = {
	title: "Components/SecretInput",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SecretField({ initialValue }: { initialValue: string }) {
	const [value, setValue] = useState(initialValue);
	return (
		<Stage>
			<div className="gw-form">
				<div className="gw-field">
					<label className="field-label" htmlFor="components-secret-value">
						value
					</label>
					<SecretInput
						id="components-secret-value"
						inputSize="sm"
						value={value}
						placeholder="the value is never shown again"
						aria-label="Secret value"
						data-testid="components-secret-value"
						onChange={(event) => setValue(event.target.value)}
					/>
				</div>
			</div>
		</Stage>
	);
}

function DrawnMaskSecretField({ initialValue }: { initialValue: string }) {
	const original = useRef<typeof CSS.supports | null>(null);
	// SecretInput asks CSS.supports once during its first render; restore it after unmount.
	if (original.current === null) {
		original.current = CSS.supports;
		CSS.supports = () => false;
	}
	useEffect(() => {
		const saved = original.current;
		return () => {
			if (saved !== null) CSS.supports = saved;
		};
	}, []);
	return <SecretField initialValue={initialValue} />;
}

export const SecretInputMasked: Story = {
	name: "Masked",
	render: () => <SecretField initialValue="ghp_1234567890" />,
};

export const SecretInputRevealed: Story = {
	name: "Revealed",
	render: () => <SecretField initialValue="ghp_1234567890" />,
	play: async () => {
		await waitUntil(
			() => document.querySelector('button[aria-label="Show secret"]') !== null,
			"Show secret control missing",
		);
		const toggle = document.querySelector('button[aria-label="Show secret"]');
		if (!(toggle instanceof HTMLButtonElement)) {
			throw new Error("Show secret control missing");
		}
		toggle.click();
		await waitUntil(
			() => document.querySelector('button[aria-label="Hide secret"]') !== null,
			"SecretInput did not reveal",
		);
	},
};

export const SecretInputDrawnMask: Story = {
	name: "Drawn mask fallback",
	render: () => <DrawnMaskSecretField initialValue="abc" />,
};
