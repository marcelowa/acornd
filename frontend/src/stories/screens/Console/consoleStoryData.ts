import type { GatewayState, UpdateStatus } from "../../../bridge";
import { defaultGateways, type FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture, wireFixtures } from "../../../storybook/fixtures";
import { findTestId } from "../../../storybook/play";

export type JsonRecord = Record<string, unknown>;

export interface ConversationSeed {
	id: string;
	title: string;
	updatedAt: number;
	running?: boolean | undefined;
	hidden?: boolean | undefined;
	root?: boolean | undefined;
	lastEntryId?: string | undefined;
	parent?: string | undefined;
}

export function asRecord(value: unknown): JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: {};
}

export const fixtureTemplate = consoleFixture();
export const templateState = asRecord(asRecord(fixtureTemplate.workspaceStates).home);
const {
	parent: _parent,
	children: _children,
	lastEntryId: _lastEntryId,
	...conversationTemplate
} = asRecord(templateState.conversation);

export function conversationRow(seed: ConversationSeed): JsonRecord {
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

export function customConsole(mutate: (state: JsonRecord) => void): FakeGatewayOptions {
	const fixture = consoleFixture();
	const states = asRecord(fixture.workspaceStates);
	const state = cloneFixture(asRecord(states.home));
	mutate(state);
	return {
		...fixture,
		workspaceStates: { ...states, home: state },
	};
}

export function withConversations(rows: ConversationSeed[]): FakeGatewayOptions {
	const conversations = rows.map(conversationRow);
	const active = conversations[0];
	return customConsole((state) => {
		state.conversations = conversations;
		if (active === undefined) delete state.conversation;
		else state.conversation = active;
	});
}

export function withReleaseStatus(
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

export function gatewayStateFixture(state: GatewayState): FakeGatewayOptions {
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

export function connectingFixture(): FakeGatewayOptions {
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

export function noGatewayFixture(): FakeGatewayOptions {
	return { ...consoleFixture(), gateways: [], activeId: "", outcomes: {} };
}

export function singleOriginFixture(): FakeGatewayOptions {
	return { ...consoleFixture(), capabilities: { multiGateway: false } };
}

export function blockedComposerFixture(blocked: "no-provider" | "no-model"): FakeGatewayOptions {
	return customConsole((state) => {
		const providers = Array.isArray(state.providers) ? state.providers : [];
		state.providers = providers.map((item) => {
			const provider = asRecord(item);
			if (blocked === "no-provider") return { ...provider, authenticated: false };
			return { ...provider, authenticated: true, models: [] };
		});
	});
}

export function releaseFixture(restartRequired: boolean): FakeGatewayOptions {
	return withReleaseStatus(consoleFixture(), {
		available: true,
		restartRequired,
	});
}

export function globalValue(
	globals: Record<string, unknown>,
	key: string,
	fallback: string,
): string {
	const value = globals[key];
	return typeof value === "string" ? value : fallback;
}

export async function waitForText(testId: string, text: string, timeoutMs = 4000): Promise<void> {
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

export async function waitForButtonDisabled(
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

export const now = Date.now();
export const yesterdayNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 1);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();
export const threeDaysAgoNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 3);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();
export const twelveDaysAgoNoon = (() => {
	const date = new Date(now);
	date.setDate(date.getDate() - 12);
	date.setHours(12, 0, 0, 0);
	return date.getTime();
})();

export const groupedRailFixture = withConversations([
	{ id: "7", title: "First", updatedAt: now },
	{ id: "2", title: "Second", updatedAt: yesterdayNoon },
	{ id: "3", title: "Third", updatedAt: threeDaysAgoNoon },
	{ id: "4", title: "Fourth", updatedAt: twelveDaysAgoNoon },
]);

export const railMarksFixture = withConversations([
	{ id: "7", title: "First", updatedAt: now },
	{ id: "2", title: "Running session", updatedAt: now, running: true },
	{ id: "3", title: "Unread session", updatedAt: now, lastEntryId: "unread-entry" },
	{ id: "4", title: "Stale run", updatedAt: now - 2 * 3_600_000, running: true },
	{ id: "5", title: "Child run", updatedAt: now, root: false, parent: "7" },
]);

export const conversationErrorFixture = (() => {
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

export const streamErrorFixture: FakeGatewayOptions = {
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

export const workspaceErrorFixture: FakeGatewayOptions = {
	...consoleFixture(),
	loadWorkspaceErrors: { home: "gateway is offline" },
};

export function workspaceButtonFixture(status: string, title?: string): FakeGatewayOptions {
	return customConsole((state) => {
		const patch = { status, running: status === "ready", ...(title ? { title } : {}) };
		state.workspace = { ...asRecord(state.workspace), ...patch };
		state.workspaces = (state.workspaces as unknown[]).map((item, index) =>
			index === 0 ? { ...asRecord(item), ...patch } : item,
		);
	});
}
