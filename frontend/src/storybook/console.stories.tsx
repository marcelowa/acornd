import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import type { GatewayState, UpdateStatus } from "../bridge";
import { defaultGateways, type FakeGatewayOptions } from "./fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "./fixtures";
import { clickTestId, findTestId, waitForTestId } from "./play";

type JsonRecord = Record<string, unknown>;

interface ConversationSeed {
	id: string;
	title: string;
	updatedAt: number;
	running?: boolean | undefined;
	hidden?: boolean | undefined;
	root?: boolean | undefined;
	lastEntryId?: string | undefined;
	parent?: string | undefined;
}

function asRecord(value: unknown): JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

const fixtureTemplate = consoleFixture();
const templateState = asRecord(asRecord(fixtureTemplate.workspaceStates).home);
const {
	parent: _parent,
	children: _children,
	lastEntryId: _lastEntryId,
	...conversationTemplate
} = asRecord(templateState.conversation);

function conversationRow(seed: ConversationSeed): JsonRecord {
	return {
		...conversationTemplate,
		id: seed.id,
		title: seed.title,
		root: seed.root ?? true,
		hidden: seed.hidden ?? false,
		running: seed.running ?? false,
		updatedAt: seed.updatedAt,
		...(seed.lastEntryId === undefined ? {} : { lastEntryId: seed.lastEntryId }),
		...(seed.parent === undefined ? {} : { parent: seed.parent }),
	};
}

function customConsole(mutate: (state: JsonRecord) => void): FakeGatewayOptions {
	const fixture = consoleFixture();
	const states = asRecord(fixture.workspaceStates);
	const state = cloneFixture(asRecord(states.home));
	mutate(state);
	return {
		...fixture,
		workspaceStates: { ...states, home: state },
	};
}

function withConversations(rows: ConversationSeed[]): FakeGatewayOptions {
	const conversations = rows.map(conversationRow);
	const active = conversations[0];
	return customConsole((state) => {
		state.conversations = conversations;
		if (active === undefined) delete state.conversation;
		else state.conversation = active;
	});
}

function withReleaseStatus(
	fixture: FakeGatewayOptions,
	patch: Partial<UpdateStatus>,
): FakeGatewayOptions {
	const states = asRecord(fixture.workspaceStates);
	const state = cloneFixture(asRecord(states.home));
	state.update = { ...asRecord(state.update), ...patch };
	const slice8 = fixture.slice8 ?? {};
	return {
		...fixture,
		workspaceStates: { ...states, home: state },
		slice8: {
			...slice8,
			updateStatus: { ...(slice8.updateStatus ?? {}), ...patch },
		},
	};
}

function gatewayStateFixture(state: GatewayState): FakeGatewayOptions {
	const fixture = consoleFixture();
	const gateways = cloneFixture(defaultGateways).map((gateway) =>
		gateway.id === "coding" ? { ...gateway, state } : gateway,
	);
	return {
		...fixture,
		gateways,
		activeId: "coding",
		outcomes: { coding: state },
	};
}

function connectingFixture(): FakeGatewayOptions {
	const fixture = consoleFixture();
	const gateways = cloneFixture(defaultGateways).map((gateway) =>
		gateway.id === "coding"
			? { ...gateway, state: "connecting" as const }
			: gateway.id === "home"
				? { ...gateway, state: "saved" as const }
				: gateway,
	);
	return {
		...fixture,
		gateways,
		activeId: "coding",
		outcomes: { coding: "connected", home: "connected", studio: "offline" },
		switchDelayMs: 120_000,
	};
}

function noGatewayFixture(): FakeGatewayOptions {
	return { ...consoleFixture(), gateways: [], activeId: "", outcomes: {} };
}

function singleOriginFixture(): FakeGatewayOptions {
	return { ...consoleFixture(), capabilities: { multiGateway: false } };
}

function blockedComposerFixture(blocked: "no-provider" | "no-model"): FakeGatewayOptions {
	return customConsole((state) => {
		const providers = Array.isArray(state.providers) ? state.providers : [];
		state.providers = providers.map((item) => {
			const provider = asRecord(item);
			if (blocked === "no-provider") return { ...provider, authenticated: false };
			return { ...provider, authenticated: true, models: [] };
		});
	});
}

function releaseFixture(restartRequired: boolean): FakeGatewayOptions {
	return withReleaseStatus(consoleFixture(), {
		available: true,
		restartRequired,
	});
}

function globalValue(globals: Record<string, unknown>, key: string, fallback: string): string {
	const value = globals[key];
	return typeof value === "string" ? value : fallback;
}

async function waitForText(testId: string, text: string, timeoutMs = 4000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const element = findTestId(testId);
		if (element !== null && (element.textContent ?? "").includes(text)) return;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 25);
		});
	}
	throw new Error(`data-testid="${testId}" did not show "${text}" within ${timeoutMs}ms`);
}

async function waitForButtonDisabled(
	testId: string,
	disabled: boolean,
	timeoutMs = 4000,
): Promise<HTMLButtonElement> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const element = findTestId(testId);
		if (element instanceof HTMLButtonElement && element.disabled === disabled) return element;
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 25);
		});
	}
	throw new Error(
		`data-testid="${testId}" did not become disabled=${disabled} within ${timeoutMs}ms`,
	);
}

const now = Date.now();
const yesterdayNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 1);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();
const threeDaysAgoNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 3);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();
const twelveDaysAgoNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 12);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();

const groupedRailFixture = withConversations([
	{ id: "7", title: "First", updatedAt: now },
	{ id: "2", title: "Second", updatedAt: yesterdayNoon },
	{ id: "3", title: "Third", updatedAt: threeDaysAgoNoon },
	{ id: "4", title: "Fourth", updatedAt: twelveDaysAgoNoon },
]);

const railMarksFixture = withConversations([
	{ id: "7", title: "First", updatedAt: now },
	{ id: "2", title: "Running session", updatedAt: now, running: true },
	{ id: "3", title: "Unread session", updatedAt: now, lastEntryId: "unread-entry" },
	{ id: "4", title: "Stale run", updatedAt: now - 2 * 3_600_000, running: true },
	{ id: "5", title: "Child run", updatedAt: now, root: false, parent: "7" },
]);

const conversationErrorFixture = (() => {
	const fixture = consoleFixture();
	const states = asRecord(fixture.workspaceStates);
	const state = cloneFixture(asRecord(states.home));
	const conversations = [
		conversationRow({ id: "7", title: "First", updatedAt: now }),
		conversationRow({ id: "2", title: "Second session", updatedAt: now }),
	];
	state.conversations = conversations;
	state.conversation = conversations[0];
	return {
		...fixture,
		workspaceStates: { ...states, home: state },
		entries: {
			...asRecord(fixture.entries),
			"home/2": cloneFixture(wireFixtures.view.entries ?? []),
		},
		conversationErrors: { select: "gateway: could not select conversation" },
	};
})();

const streamErrorFixture: FakeGatewayOptions = {
	...consoleFixture(),
	streamDelayMs: 0,
	streamEvents: {
		"home/7": [
			{
				delayMs: 0,
				kind: "error",
				data: "gateway stream failed: connection reset",
			},
		],
	},
};

const workspaceErrorFixture: FakeGatewayOptions = {
	...consoleFixture(),
	loadWorkspaceErrors: { home: "gateway is offline" },
};

const meta = {
	title: "Screens/Console",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SessionOpen: Story = {
	name: "Session open — transcript and composer",
	parameters: { storybook: { fixture: "console-default" } },
};

export const EmptySessions: Story = {
	name: "Sessions empty — No sessions yet",
	parameters: { storybook: { fixture: "console-empty" } },
};

export const Opening: Story = {
	name: "Workspace opening — attaching",
	parameters: { storybook: { fixture: "console-opening" } },
};

export const Offline: Story = {
	name: "Gateway offline — No answer, Retry and Gateways…",
	parameters: { storybook: { fixture: "console-offline" } },
};

export const NoGateway: Story = {
	name: "No gateway",
	parameters: { storybook: { fixture: noGatewayFixture() } },
	play: async () => {
		await waitForText("gateway-state", "No gateway");
	},
};

export const Connecting: Story = {
	name: "Connecting to gateway — GET /api/session",
	parameters: { storybook: { fixture: connectingFixture() } },
	play: async ({ globals }) => {
		const host = globalValue(globals, "host", "desktop");
		const layout = globalValue(globals, "layout", "wide");
		if (host !== "desktop") {
			await waitForText("gateway-state", "Connecting to");
			return;
		}
		if (layout === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
			await clickTestId("compact-gateway-chip");
			await waitForTestId("gateways");
			await clickTestId("gateway-row-home");
			await clickTestId("gateway-switch");
			const back = document.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
			if (back === null) throw new Error("missing Back control");
			back.click();
			await clickTestId("compact-sessions-close");
			await waitForText("gateway-state", "Connecting to");
			return;
		}
		await waitForTestId("workspace-switcher");
		await clickTestId("gateway-switcher");
		await clickTestId("gateway-option-home");
		await waitForText("gateway-state", "Connecting to");
	},
};

export const Unauthorized: Story = {
	name: "Gateway unauthorized — Token rejected",
	parameters: { storybook: { fixture: gatewayStateFixture("unauthorized") } },
	play: async () => {
		await waitForText("gateway-state", "Token rejected");
	},
};

export const WorkspaceError: Story = {
	name: "Workspace error — gateway is offline, Retry",
	parameters: { storybook: { fixture: workspaceErrorFixture } },
	play: async () => {
		await waitForText("workspace-error", "gateway is offline");
	},
};

export const StreamError: Story = {
	name: "Stream error — gateway stream failed, Reconnecting… and Retry",
	parameters: { storybook: { fixture: streamErrorFixture } },
	play: async () => {
		await waitForText("stream-state", "Reconnecting…");
	},
};

export const ConversationError: Story = {
	name: "Conversation error — gateway: could not select conversation, Dismiss",
	parameters: { storybook: { fixture: conversationErrorFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await clickTestId("compact-sessions");
		}
		await clickTestId("conversation-2");
		await waitForText("conversation-error", "gateway: could not select conversation");
	},
};

export const HiddenFilterEmpty: Story = {
	name: "Filter empty — No hidden sessions",
	parameters: { storybook: { fixture: "console-empty" } },
	play: async ({ globals }) => {
		await waitForTestId("empty-console");
		if (globalValue(globals, "layout", "wide") === "compact") {
			await clickTestId("compact-sessions");
		}
		await clickTestId("hidden-filter");
		await waitForText("empty-hidden", "No hidden sessions");
	},
};

export const RailGrouped: Story = {
	name: "Rail grouped — Today, Yesterday, This week, Older",
	parameters: { storybook: { fixture: groupedRailFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
		}
		await waitForTestId("conversation-4");
	},
};

export const RailMarks: Story = {
	name: "Rail marks — running, unread, stale and child rows",
	parameters: { storybook: { fixture: railMarksFixture } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") {
			await waitForTestId("compact-sessions");
			await clickTestId("compact-sessions");
		}
		await waitForTestId("conversation-5");
	},
};

export const RailResized: Story = {
	name: "Rail resized — wider session list",
	parameters: {
		storybook: {
			fixture: "console-default",
			storage: { "acornd.ui.railWidth": 420 },
		},
	},
};

export const NoProvider: Story = {
	name: "Composer blocked — No provider connected",
	parameters: { storybook: { fixture: blockedComposerFixture("no-provider") } },
	play: async () => {
		await waitForText("composer-blocked", "No provider connected");
	},
};

export const NoModel: Story = {
	name: "Composer blocked — No model allowed",
	parameters: { storybook: { fixture: blockedComposerFixture("no-model") } },
	play: async () => {
		await waitForText("composer-blocked", "No model allowed");
	},
};

export const WorkspaceSwitcher: Story = {
	name: "Workspace switcher — Home, New workspace…, Manage workspaces…",
	parameters: { storybook: { fixture: "console-default" } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		await waitForText("conversation-7", "First");
		await clickTestId("workspace-switcher");
		await waitForText("workspace-popover", "Manage workspaces…");
	},
};

export const GatewaySwitcher: Story = {
	name: "Gateway switcher — coding, home, studio and actions",
	parameters: { storybook: { fixture: "console-default" } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		// Single-origin web keeps the switcher disabled; GatewaySingleOrigin shows that state.
		if (globalValue(globals, "host", "desktop") === "web") {
			await waitForButtonDisabled("gateway-switcher", true);
			return;
		}
		const switcher = await waitForButtonDisabled("gateway-switcher", false);
		switcher.click();
		await waitForText("gateway-popover", "Manage gateways…");
	},
};

export const GatewaySingleOrigin: Story = {
	name: "Gateway switcher — single-origin, disabled",
	parameters: { storybook: { fixture: singleOriginFixture() } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") !== "wide") return;
		await waitForButtonDisabled("gateway-switcher", true);
		await waitForText("gateway-switcher", "coding");
	},
};

export const ReleaseAvailable: Story = {
	name: "Release mark — 1.1.0 available",
	parameters: { storybook: { fixture: releaseFixture(false) } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") return;
		await waitForText("release-mark", "1.1.0");
	},
};

export const ReleaseRestart: Story = {
	name: "Release mark — Restart pending",
	parameters: { storybook: { fixture: releaseFixture(true) } },
	play: async ({ globals }) => {
		if (globalValue(globals, "layout", "wide") === "compact") return;
		await waitForText("release-mark", "Restart");
	},
};
