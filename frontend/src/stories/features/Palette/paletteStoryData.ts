import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { consoleFixture } from "../../../storybook/fixtures";
import { findTestId, waitForAnyTestId } from "../../../storybook/play";

export const HOME_WORKSPACE = "home";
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

export function homeFixture(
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

/** Two workspaces; only the first session of the open one is `root`, as the worker sends it. */
export function twoWorkspacesFixture(): FakeGatewayOptions {
	const fixture = homeFixture();
	const home = recordOf(fixture.workspaceStates?.[HOME_WORKSPACE]);
	const first = recordOf(home.conversation);
	const now = Date.now();
	const session = (id: string, title: string, minutes: number) => ({
		...first,
		id,
		title,
		root: id === "7",
		parent: undefined,
		children: undefined,
		running: false,
		updatedAt: now - minutes * 60_000,
	});
	const sessions = [
		session("7", "First", 30),
		session("8", "Rail status colours", 2),
		session("9", "Release notes", 12),
		{ ...session("10", "Read the worker tests", 5), parent: "9" },
	];
	const workspace = { ...recordOf(home.workspace), stage: "", error: "" };
	const site = { ...workspace, name: "site", title: "Marketing site", kind: "room" };
	const workspaces = [workspace, { ...site, running: false, status: "stopped" }];
	const siteSessions = [session("7", "Pricing page", 90)];
	return {
		...fixture,
		workspaceStates: {
			[HOME_WORKSPACE]: {
				...home,
				workspace,
				workspaces,
				conversation: sessions[0],
				conversations: sessions,
			},
			site: {
				...home,
				workspace: site,
				workspaces: [workspace, site],
				conversation: siteSessions[0],
				conversations: siteSessions,
			},
		},
	};
}

export function paletteDisabledFixture(): FakeGatewayOptions {
	return homeFixture((state) => {
		patchConversation(state, { running: false });
		patchCan(state, { create: false, hide: false });
	});
}

export async function waitForCondition(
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

export function setPaletteQuery(value: string): void {
	const input = findTestId("palette-input");
	if (!(input instanceof HTMLInputElement)) throw new Error("palette input not found");
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("input value setter not found");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function waitForPaletteOrCompact(): Promise<HTMLElement | null> {
	const base = await waitForAnyTestId(["palette", "compact-shell"]);
	return base.dataset.testid === "palette" ? base : null;
}
