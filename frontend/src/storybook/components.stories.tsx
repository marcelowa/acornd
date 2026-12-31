import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnchoredMenu } from "../compact/AnchoredMenu";
import { BottomSheet } from "../compact/BottomSheet";
import { ScreenHeader } from "../compact/ScreenHeader";
import { CopyButton } from "../components/CopyButton";
import { KebabIcon } from "../components/icons";
import { Button, Chip, Dot, Kbd, Section, StaticChip, Tag } from "../components/primitives";
import { ReleaseMark } from "../components/ReleaseMark";
import { SecretInput } from "../components/SecretInput";
import { WindowFrame } from "../components/WindowFrame";
import { RealInspector } from "../inspector/RealInspector";
import { deriveInspector } from "../inspector/inspectorData";
import { defaultSlice8UpdateStatus } from "./fakeGateway";
import { normalizeStoryGlobals } from "./installStory";
import { clickTestId } from "./play";

const meta = {
	title: "Screens/Components",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Stage({ children }: { children: ReactNode }) {
	return (
		<div className="app">
			<div className="pane-b">{children}</div>
		</div>
	);
}

function CompactStage({ children }: { children: ReactNode }) {
	return <div className="compact">{children}</div>;
}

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

export const ButtonDefault: Story = {
	name: "Button — default",
	render: () => (
		<Stage>
			<div className="row">
				<Button>Copy</Button>
			</div>
		</Stage>
	),
};

export const ButtonPrimary: Story = {
	name: "Button — primary",
	render: () => (
		<Stage>
			<div className="row">
				<Button variant="primary">Send</Button>
			</div>
		</Stage>
	),
};

export const ButtonGhost: Story = {
	name: "Button — ghost",
	render: () => (
		<Stage>
			<div className="row">
				<Button variant="ghost">Cancel</Button>
			</div>
		</Stage>
	),
};

export const ButtonDisabled: Story = {
	name: "Button — disabled",
	render: () => (
		<Stage>
			<div className="row">
				<Button disabled>Continue</Button>
			</div>
		</Stage>
	),
};

export const ChipDefault: Story = {
	name: "Chip — general with tri indicator",
	render: () => (
		<Stage>
			<div className="row">
				<Chip>general</Chip>
			</div>
		</Stage>
	),
};

export const ChipMono: Story = {
	name: "Chip — mono claude-sonnet-5-5",
	render: () => (
		<Stage>
			<div className="row">
				<Chip mono>claude-sonnet-5-5</Chip>
			</div>
		</Stage>
	),
};

export const ChipDisabled: Story = {
	name: "Chip — disabled general",
	render: () => (
		<Stage>
			<div className="row">
				<Chip disabled>general</Chip>
			</div>
		</Stage>
	),
};

export const StaticChipPlain: Story = {
	name: "StaticChip — inherits install",
	render: () => (
		<Stage>
			<div className="row">
				<StaticChip>inherits install</StaticChip>
			</div>
		</Stage>
	),
};

export const StaticChipMono: Story = {
	name: "StaticChip — mono pinned",
	render: () => (
		<Stage>
			<div className="row">
				<StaticChip mono>pinned</StaticChip>
			</div>
		</Stage>
	),
};

export const TagDefault: Story = {
	name: "Tag — default personal",
	render: () => (
		<Stage>
			<div className="row">
				<Tag>personal</Tag>
			</div>
		</Stage>
	),
};

export const TagOk: Story = {
	name: "Tag — ok ready",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="ok">ready</Tag>
			</div>
		</Stage>
	),
};

export const TagWarn: Story = {
	name: "Tag — warn opening",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="warn">opening</Tag>
			</div>
		</Stage>
	),
};

export const TagMute: Story = {
	name: "Tag — mute read-only",
	render: () => (
		<Stage>
			<div className="row">
				<Tag tone="mute">read-only</Tag>
			</div>
		</Stage>
	),
};

export const DotOk: Story = {
	name: "Dot — ok",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="ok" />
			</div>
		</Stage>
	),
};

export const DotRun: Story = {
	name: "Dot — run",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="run" />
			</div>
		</Stage>
	),
};

export const DotWarn: Story = {
	name: "Dot — warn",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="warn" />
			</div>
		</Stage>
	),
};

export const DotErr: Story = {
	name: "Dot — err",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="err" />
			</div>
		</Stage>
	),
};

export const DotIdle: Story = {
	name: "Dot — idle",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="idle" />
			</div>
		</Stage>
	),
};

export const DotStale: Story = {
	name: "Dot — stale",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="stale" />
			</div>
		</Stage>
	),
};

export const DotUnread: Story = {
	name: "Dot — unread",
	render: () => (
		<Stage>
			<div className="row">
				<Dot tone="unread" />
			</div>
		</Stage>
	),
};

export const KbdSlash: Story = {
	name: "Kbd — slash command key",
	render: () => (
		<Stage>
			<div className="row">
				<Kbd>/</Kbd>
			</div>
		</Stage>
	),
};

export const SectionRun: Story = {
	name: "Section — RUN heading and rows",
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

export const WindowFrameUnscoped: Story = {
	name: "WindowFrame — title without gateway scope",
	render: () => (
		<WindowFrame title="Settings" scoped={false}>
			<div className="pane-b" />
		</WindowFrame>
	),
};

export const WindowFrameScoped: Story = {
	name: "WindowFrame — gateway-scoped title",
	render: () => (
		<WindowFrame title="Settings">
			<div className="pane-b" />
		</WindowFrame>
	),
};

export const WindowFrameClose: Story = {
	name: "WindowFrame — close button",
	render: () => (
		<WindowFrame title="Settings" onClose={() => undefined}>
			<div className="pane-b" />
		</WindowFrame>
	),
};

export const CopyButtonIdle: Story = {
	name: "CopyButton — Copy link",
	render: () => (
		<Stage>
			<div className="row">
				<CopyButton value="/invite#ABCDEFGH23456789" label="Copy link" testId="copy-link" />
			</div>
		</Stage>
	),
};

export const CopyButtonCopied: Story = {
	name: "CopyButton — Copied after click",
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

export const SecretInputMasked: Story = {
	name: "SecretInput — masked",
	render: () => <SecretField initialValue="ghp_1234567890" />,
};

export const SecretInputRevealed: Story = {
	name: "SecretInput — revealed",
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
	name: "SecretInput — drawn mask fallback",
	render: () => <DrawnMaskSecretField initialValue="abc" />,
};

export const ReleaseMarkAvailable: Story = {
	name: "ReleaseMark — update available v0.14.4",
	render: () => (
		<Stage>
			<div className="row">
				<ReleaseMark status={defaultSlice8UpdateStatus} onOpen={() => undefined} />
			</div>
		</Stage>
	),
};

export const ReleaseMarkNoVersion: Story = {
	name: "ReleaseMark — update available, no version",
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
	name: "ReleaseMark — Restart required",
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

export const BottomSheetDefault: Story = {
	name: "BottomSheet — default sheet (Rename session)",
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
	name: "BottomSheet — tall sheet (Inspector)",
	render: () => (
		<CompactStage>
			<BottomSheet title="Inspector" testId="inspector-sheet" tall onClose={() => undefined}>
				<RealInspector data={inspectorData} />
			</BottomSheet>
		</CompactStage>
	),
};

export const BottomSheetFooter: Story = {
	name: "BottomSheet — footer actions (Cancel and Save)",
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

export const AnchoredMenuBelow: Story = {
	name: "AnchoredMenu — opens below anchor",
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
	name: "AnchoredMenu — opens above anchor",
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

export const ScreenHeaderTitle: Story = {
	name: "ScreenHeader — title and back button",
	render: () => (
		<CompactStage>
			<div className="compact-screen">
				<ScreenHeader title="Gateways" onBack={() => undefined} />
			</div>
		</CompactStage>
	),
};

export const ScreenHeaderSubtitle: Story = {
	name: "ScreenHeader — subtitle all workspaces",
	render: () => (
		<CompactStage>
			<div className="compact-screen">
				<ScreenHeader title="Runs" subtitle="all workspaces" onBack={() => undefined} />
			</div>
		</CompactStage>
	),
};

export const ScreenHeaderRight: Story = {
	name: "ScreenHeader — right control",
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
