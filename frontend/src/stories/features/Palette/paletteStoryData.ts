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
