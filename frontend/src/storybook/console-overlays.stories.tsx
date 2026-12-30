import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import type { FakeGatewayOptions } from "./fakeGateway";
import { consoleFixture } from "./fixtures";
import { clickTestId, findTestId, waitForAnyTestId, waitForTestId } from "./play";

const meta = {
	title: "Screens/Console overlays",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const HOME_WORKSPACE = "home";
const HOME_ENTRIES = "home/7";

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function listOf(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function patchConversation(state: Record<string, unknown>, patch: Record<string, unknown>): void {
	const conversation = recordOf(state.conversation);
	const id = String(conversation.id ?? "");
	state.conversation = { ...conversation, ...patch };
	state.conversations = listOf(state.conversations).map((item) => {
		const entry = recordOf(item);
		return String(entry.id ?? "") === id ? { ...entry, ...patch } : item;
	});
}

function patchCan(state: Record<string, unknown>, patch: Record<string, unknown>): void {
	state.can = { ...recordOf(state.can), ...patch };
}

// The canonical provider model id does not match the conversation binding; align it so
// contextWindow resolves and the context bar can render.
function alignProviderModel(state: Record<string, unknown>): void {
	const modelId = recordOf(state.agent).modelId;
	if (typeof modelId !== "string" || modelId === "") return;
	state.providers = listOf(state.providers).map((providerValue, providerIndex) => {
		const provider = recordOf(providerValue);
		if (providerIndex !== 0) return provider;
		const models = listOf(provider.models).map((modelValue, modelIndex) => {
			const model = recordOf(modelValue);
			return modelIndex === 0 ? { ...model, id: modelId } : model;
		});
		return { ...provider, models };
	});
}

function addAssistantUsage(entries: unknown[]): void {
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = recordOf(entries[index]);
		if (entry.kind !== "pi.assistant") continue;
		const model = listOf(entry.model).map((messageValue, messageIndex) => {
			if (messageIndex !== 0) return messageValue;
			return {
				...recordOf(messageValue),
				usage: { input: 82000, output: 1000, cacheRead: 0 },
			};
		});
		entries[index] = { ...entry, model };
		return;
	}
}

function homeFixture(
	modify?: (state: Record<string, unknown>, entries: unknown[]) => void,
	patch: Partial<FakeGatewayOptions> = {},
): FakeGatewayOptions {
	const base = consoleFixture();
	const states = base.workspaceStates ?? {};
	const state = recordOf(states[HOME_WORKSPACE]);
	const baseEntries = base.entries ?? {};
	const entries = [...(baseEntries[HOME_ENTRIES] ?? [])];
	modify?.(state, entries);
	return {
		...base,
		...patch,
		workspaceStates: { ...states, [HOME_WORKSPACE]: state },
		entries: { ...baseEntries, [HOME_ENTRIES]: entries },
	};
}

function addContextUsage(state: Record<string, unknown>, entries: unknown[]): void {
	alignProviderModel(state);
	addAssistantUsage(entries);
}

function contextFixture(patch: Partial<FakeGatewayOptions> = {}): FakeGatewayOptions {
	return homeFixture(addContextUsage, patch);
}

function notRunningFixture(): FakeGatewayOptions {
	return homeFixture((state) => {
		patchConversation(state, { running: false });
	});
}

function menuDisabledFixture(): FakeGatewayOptions {
	return homeFixture((state) => {
		patchCan(state, { rename: false, hide: false });
	});
}

function paletteDisabledFixture(): FakeGatewayOptions {
	return homeFixture((state) => {
		patchConversation(state, { running: false });
		patchCan(state, { create: false, hide: false });
	});
}

function inspectorContextFixture(): FakeGatewayOptions {
	return homeFixture((state, entries) => {
		addContextUsage(state, entries);
		state.run = { startedAt: 1700000000000, elapsedMs: 134000 };
	});
}

function isCompact(): boolean {
	return findTestId("compact-shell") !== null;
}

async function waitForCondition(
	condition: () => boolean,
	message: string,
	timeoutMs = 3000,
): Promise<void> {
	const started = Date.now();
	while (!condition()) {
		if (Date.now() - started > timeoutMs) throw new Error(message);
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 10);
		});
	}
}

async function openSessionMenu(): Promise<HTMLElement> {
	await waitForTestId("entry-1");
	await clickTestId(isCompact() ? "compact-session-menu" : "desktop-session-menu");
	return await waitForAnyTestId(["session-menu", "session-menu-sheet"]);
}

function findMenuItem(menu: HTMLElement, label: string): HTMLButtonElement | undefined {
	return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find(
		(candidate) => candidate.textContent?.trim() === label,
	);
}

function clickMenuItem(menu: HTMLElement, label: string): void {
	const item = findMenuItem(menu, label);
	if (item === undefined) throw new Error(`menu item "${label}" not found`);
	item.click();
}

async function openCompactDialog(): Promise<void> {
	const menu = await openSessionMenu();
	clickMenuItem(menu, "Compact…");
	await waitForAnyTestId(["compact-dialog", "compact-sheet"]);
}

function patchPendingBridge(method: "compactPreview" | "compactConversation"): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("storybook bridge was not installed");
	bridge[method] = () => new Promise<never>(() => {});
}

function setPaletteQuery(value: string): void {
	const input = findTestId("palette-input");
	if (!(input instanceof HTMLInputElement)) throw new Error("palette input not found");
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("input value setter not found");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function waitForPaletteOrCompact(): Promise<HTMLElement | null> {
	const base = await waitForAnyTestId(["palette", "compact-shell"]);
	return base.dataset.testid === "palette" ? base : null;
}

export const SessionMenuRunning: Story = {
	name: "Session menu — running, Stop run",
	parameters: {
		storybook: { fixture: homeFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		const menu = await openSessionMenu();
		await waitForCondition(
			() => (menu.textContent ?? "").includes("Stop run"),
			"running session menu did not show Stop run",
		);
	},
};

export const SessionMenuNotRunning: Story = {
	name: "Session menu — not running, no Stop run",
	parameters: {
		storybook: { fixture: notRunningFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		const menu = await openSessionMenu();
		await waitForCondition(
			() => !(menu.textContent ?? "").includes("Stop run"),
			"not-running session menu still showed Stop run",
		);
	},
};

export const SessionMenuDisabled: Story = {
	name: "Session menu — Rename and Hide disabled",
	parameters: {
		storybook: { fixture: menuDisabledFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		const menu = await openSessionMenu();
		await waitForCondition(
			() =>
				findMenuItem(menu, "Rename")?.disabled === true &&
				findMenuItem(menu, "Hide")?.disabled === true,
			"session menu did not disable Rename and Hide",
		);
	},
};

export const RenameSession: Story = {
	name: "Rename session — title input",
	parameters: {
		storybook: { fixture: homeFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		const menu = await openSessionMenu();
		clickMenuItem(menu, "Rename");
		await waitForTestId("rename-input");
	},
};

export const CompactDialogLoading: Story = {
	name: "Compact dialog — loading preview",
	parameters: {
		storybook: { fixture: contextFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		patchPendingBridge("compactPreview");
		await openCompactDialog();
		await waitForTestId("compact-loading");
		await waitForCondition(
			() => (findTestId("compact-loading")?.textContent ?? "").includes("Loading…"),
			"compact dialog did not show Loading…",
		);
	},
};

export const CompactDialogPreview: Story = {
	name: "Compact dialog — 5 entries, 2 turns and 41% context",
	parameters: {
		storybook: { fixture: contextFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		await openCompactDialog();
		await waitForTestId("compact-context");
		await waitForCondition(
			() => (findTestId("compact-context")?.textContent ?? "").includes("41%"),
			"compact dialog did not show 41% context",
		);
	},
};

export const CompactDialogApplying: Story = {
	name: "Compact dialog — applying, Compacting…",
	parameters: {
		storybook: { fixture: contextFixture(), workspace: HOME_WORKSPACE },
	},
	play: async () => {
		patchPendingBridge("compactConversation");
		await openCompactDialog();
		await waitForTestId("compact-context");
		await clickTestId("compact-confirm");
		await waitForCondition(
			() => (findTestId("compact-confirm")?.textContent ?? "").includes("Compacting…"),
			"compact dialog did not show Compacting…",
		);
	},
};

export const CompactDialogPreviewError: Story = {
	name: "Compact dialog — preview error, gateway: preview refused",
	parameters: {
		storybook: {
			fixture: contextFixture({
				conversationErrors: { compactPreview: "gateway: preview refused" },
			}),
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		await openCompactDialog();
		await waitForTestId("compact-error");
		await waitForCondition(
			() =>
				(findTestId("compact-error")?.textContent ?? "").includes(
					"gateway: preview refused",
				),
			"compact dialog did not show the preview error",
		);
	},
};

export const CompactDialogApplyError: Story = {
	name: "Compact dialog — apply error, gateway: compact refused",
	parameters: {
		storybook: {
			fixture: contextFixture({
				conversationErrors: { compact: "gateway: compact refused" },
			}),
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		await openCompactDialog();
		await waitForTestId("compact-context");
		await clickTestId("compact-confirm");
		await waitForTestId("compact-error");
		await waitForCondition(
			() =>
				(findTestId("compact-error")?.textContent ?? "").includes(
					"gateway: compact refused",
				),
			"compact dialog did not show the apply error",
		);
	},
};

// The workspace sheet lives in the compact sessions screen; the wide shell has no equivalent.
export const WorkspaceSheet: Story = {
	name: "Workspace sheet — workspace list",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/sessions",
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		await waitForAnyTestId(["conversation-7", "transcript"]);
		if (!isCompact()) return;
		await clickTestId("compact-workspace-switcher");
		await waitForTestId("workspace-sheet");
		await waitForTestId("workspace-option-home");
	},
};

export const InspectorSections: Story = {
	name: "Inspector — Run, Usage and This session",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/inspector",
			workspace: HOME_WORKSPACE,
		},
	},
};

export const InspectorContextBar: Story = {
	name: "Inspector — context bar 82k / 200k",
	parameters: {
		storybook: {
			fixture: inspectorContextFixture(),
			route: "/inspector",
			workspace: HOME_WORKSPACE,
		},
	},
};

export const InspectorEmptySections: Story = {
	name: "Inspector — empty Usage and This session sections",
	parameters: {
		storybook: {
			fixture: consoleFixture({ empty: true }),
			route: "/inspector",
			workspace: HOME_WORKSPACE,
		},
	},
};

// Palette and keyboard shortcuts render in the wide shell; compact uses its own sheets.
export const PaletteGrouped: Story = {
	name: "Palette — grouped sessions and actions",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
	},
};

export const PaletteFiltered: Story = {
	name: "Palette — filtered matches for First",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
		setPaletteQuery("First");
		await waitForCondition(
			() => document.querySelectorAll(".palette .pi-row").length === 1,
			"palette did not filter to one session",
		);
	},
};

export const PaletteNoMatches: Story = {
	name: "Palette — no matches",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-session-7");
		setPaletteQuery("zzz");
		await waitForCondition(
			() => (palette.textContent ?? "").includes("No matches"),
			"palette did not show No matches",
		);
	},
};

export const PaletteNoShortcutHints: Story = {
	name: "Palette — no ⌘K or footer hints",
	parameters: {
		storybook: {
			fixture: homeFixture(undefined, { capabilities: { shortcuts: false } }),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForCondition(
			() =>
				palette.querySelector(".pf") === null &&
				palette.querySelector(".pi > .mono") === null,
			"palette still showed shortcut hints",
		);
	},
};

export const PaletteDisabledItems: Story = {
	name: "Palette — New session, Hide and Stop run disabled",
	parameters: {
		storybook: {
			fixture: paletteDisabledFixture(),
			route: "/",
			query: { palette: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
	play: async () => {
		const palette = await waitForPaletteOrCompact();
		if (palette === null) return;
		await waitForTestId("palette-item-action-new");
		await waitForCondition(() => {
			const newSession = findTestId("palette-item-action-new");
			const hide = findTestId("palette-item-action-hide");
			const stop = findTestId("palette-item-action-stop");
			return (
				newSession instanceof HTMLButtonElement &&
				newSession.disabled &&
				hide instanceof HTMLButtonElement &&
				hide.disabled &&
				stop instanceof HTMLButtonElement &&
				stop.disabled
			);
		}, "palette disabled actions were not disabled");
	},
};

// The sheet only opens on a desktop host with keyboard shortcuts enabled (mouse input, wide shell).
export const ShortcutsSheet: Story = {
	name: "Keyboard shortcuts — Sessions, Composer and Windows",
	parameters: {
		storybook: {
			fixture: homeFixture(),
			route: "/",
			query: { shortcuts: "1" },
			workspace: HOME_WORKSPACE,
		},
	},
};
