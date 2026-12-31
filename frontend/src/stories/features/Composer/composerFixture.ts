import type { SlashCommand } from "../../../bridge";
import type { FakeGatewayOptions, FakeStreamScript } from "../../../storybook/fakeGateway";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";
import { cloneFixture, consoleFixture, wireFixtures } from "../../../storybook/fixtures";

function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * The provider and agent shapes the journey tests already use for the composer. They extend the
 * canonical home workspace state so the picker groups, effort levels and stale model states are
 * reachable without inventing a second fixture file.
 */
const composerProviders = [
	{
		id: "anthropic",
		name: "Anthropic",
		authenticated: true,
		source: "env",
		authType: "api_key",
		authTypes: ["api_key"],
		models: [
			{
				id: "sonnet-4.5",
				name: "sonnet-4.5",
				contextWindow: 200000,
				thinkingLevels: ["off", "low", "medium", "high"],
			},
			{
				id: "haiku-4.5",
				name: "haiku-4.5",
				contextWindow: 200000,
				thinkingLevels: ["off", "low", "medium"],
			},
			{
				id: "opus-4.5",
				name: "opus-4.5",
				contextWindow: 200000,
				thinkingLevels: ["off", "low", "medium", "high"],
			},
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		authenticated: true,
		source: "env",
		authType: "api_key",
		authTypes: ["api_key"],
		models: [
			{
				id: "gpt-5.2",
				name: "gpt-5.2",
				contextWindow: 400000,
				thinkingLevels: ["off", "low", "medium", "high"],
			},
		],
	},
	{
		id: "unused",
		name: "Unused",
		authenticated: false,
		authTypes: [],
		models: [{ id: "hidden-model", name: "hidden-model" }],
	},
];

const composerAgents = [
	{
		name: "general",
		description: "The agent every conversation has.",
		source: "built-in",
		layer: "built-in",
	},
	{
		name: "reviewer",
		description: "Reads a diff and writes notes, never edits.",
		source: "agents/reviewer.md",
		layer: "global",
	},
];

export const composerCommands: SlashCommand[] = [
	{ name: "compact", description: "Compact the context now", source: "builtin" },
	{
		name: "context",
		description: "Show what the model saw",
		source: "workspace",
		argumentHint: "[turn]",
	},
	{ name: "review", description: "Review the diff", source: "workspace" },
	...Array.from({ length: 9 }, (_, index) => ({
		name: `extra-${index}`,
		description: `Extra ${index}`,
		source: "builtin",
	})),
];

export interface ComposerFixtureInput extends Omit<
	FakeGatewayOptions,
	"workspaceStates" | "entries"
> {
	entries?: unknown[] | undefined;
	mutateState?: ((state: Record<string, unknown>) => void) | undefined;
}

/**
 * A clean home-workspace composer variant built on the shared console fixture. Each story changes
 * only the fields its state needs: draft, providers, running, worker status, or stream frames.
 */
export function composerFixture(input: ComposerFixtureInput = {}): FakeGatewayOptions {
	const { mutateState, entries, ...rest } = input;
	const base = consoleFixture();
	const workspaceStates = asRecord(base.workspaceStates);
	const home = asRecord(workspaceStates?.home);
	const state = cloneFixture(home ?? {}) as Record<string, unknown>;
	state.providers = cloneFixture(composerProviders);
	state.agents = cloneFixture(composerAgents);
	state.agent = {
		provider: "anthropic",
		modelId: "sonnet-4.5",
		thinkingLevel: "medium",
		definition: "general",
	};
	state.defaultModel = { provider: "anthropic", modelId: "sonnet-4.5" };
	state.defaultThinking = "medium";
	state.defaultAgent = "general";
	state.inherited = { model: true, thinking: true, agent: true };
	state.subagent = false;
	state.workerUp = true;
	delete state.draft;
	const active = asRecord(state.conversation);
	if (active !== null) {
		state.conversation = { ...active, hidden: false, running: false };
	}
	if (Array.isArray(state.conversations)) {
		state.conversations = state.conversations.map((item) => {
			const record = asRecord(item);
			return record === null ? item : { ...record, hidden: false, running: false };
		});
	}
	mutateState?.(state);
	return {
		...base,
		workspaceStates: { home: state },
		entries: { "home/7": cloneFixture(entries ?? viewEntries()) },
		...rest,
	};
}

export function noModelProviders(): unknown[] {
	return cloneFixture(composerProviders.map((provider) => ({ ...provider, models: [] })));
}

export function setConversationRunning(state: Record<string, unknown>, running: boolean): void {
	const active = asRecord(state.conversation);
	if (active !== null) state.conversation = { ...active, running };
	if (!Array.isArray(state.conversations)) return;
	state.conversations = state.conversations.map((item) => {
		const record = asRecord(item);
		return record === null ? item : { ...record, running };
	});
}

export function viewEntries(): unknown[] {
	return cloneFixture(wireFixtures.view.entries ?? []);
}

export function firstUserEntry(): unknown[] {
	const first = viewEntries()[0];
	return first === undefined ? [] : [first];
}

export function entriesWithUsage(input: number): unknown[] {
	return viewEntries().map((entry) => {
		const record = asRecord(entry);
		if (record === null || record.kind !== "pi.assistant") return entry;
		const messages = Array.isArray(record.model)
			? record.model.map((message) => {
					const value = asRecord(message);
					if (value === null) return message;
					return {
						...value,
						usage: { input, output: 1000, cacheRead: 0 },
					};
				})
			: record.model;
		return { ...record, model: messages };
	});
}

export function draftState(
	text: string,
	attachments: unknown[] = [],
	updatedAt?: number,
): Record<string, unknown> {
	return {
		text,
		attachments,
		...(updatedAt === undefined ? {} : { updatedAt }),
	};
}

export function draftAttachment(
	id: string,
	name: string,
	size: number,
	mime: string,
): Record<string, unknown> {
	return { id, name, size, mime };
}

export function inboxFrame(
	items: Array<{ id: string; mode: "followUp" | "steer"; content: string }>,
): FakeStreamScript {
	return {
		delayMs: 20,
		kind: "frame",
		data: {
			type: "view",
			conversationId: "7",
			seq: 1,
			pages: true,
			value: {
				entries: viewEntries(),
				docs: { "pi.inbox": { items } },
			},
		},
	};
}

export function waitForCondition<T>(
	read: () => T | null | undefined | false,
	description: string,
	timeoutMs = 4000,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const started = Date.now();
		const check = (): void => {
			const value = read();
			if (value !== null && value !== undefined && value !== false) {
				resolve(value);
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				reject(new Error(`${description} within ${timeoutMs}ms`));
				return;
			}
			window.setTimeout(check, 16);
		};
		check();
	});
}

export function waitForSelector(selector: string, timeoutMs = 4000): Promise<HTMLElement> {
	return waitForCondition(
		() => {
			const found = document.querySelector(selector);
			return found instanceof HTMLElement ? found : null;
		},
		`selector ${selector} did not appear`,
		timeoutMs,
	);
}

export function waitForText(testId: string, text: string, timeoutMs = 4000): Promise<HTMLElement> {
	return waitForCondition(
		() => {
			const found = findTestId(testId);
			return found !== null && (found.textContent ?? "").includes(text) ? found : null;
		},
		`${testId} did not show "${text}"`,
		timeoutMs,
	);
}

export async function waitForNoTestId(testId: string, timeoutMs = 4000): Promise<void> {
	await waitForCondition(() => findTestId(testId) === null, `${testId} did not close`, timeoutMs);
}

export async function waitForConsole(): Promise<void> {
	await waitForTestId("composer-input");
	await waitForTestId("entry-1");
}

export function setValueByTestId(testId: string, value: string): void {
	const element = waitForTestIdSync(testId);
	if (element instanceof HTMLTextAreaElement) {
		const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
		setter?.call(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
		return;
	}
	if (element instanceof HTMLInputElement) {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	}
}

function waitForTestIdSync(testId: string): HTMLElement {
	const found = findTestId(testId);
	if (found === null) throw new Error(`data-testid="${testId}" is not on screen`);
	return found;
}

export function pressKey(key: string): void {
	const input = waitForTestIdSync("composer-input");
	input.focus();
	input.dispatchEvent(
		new KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
		}),
	);
}

export interface StoryUploadFile {
	name: string;
	mime: string;
	text: string;
}

export async function uploadFiles(files: StoryUploadFile[]): Promise<void> {
	await waitForConsole();
	await waitForCondition(() => {
		const attach = findTestId("attach");
		return attach instanceof HTMLButtonElement && !attach.disabled ? attach : null;
	}, "composer attach control did not enable");
	const input = await waitForTestId("attach-input");
	if (!(input instanceof HTMLInputElement)) {
		throw new Error('data-testid="attach-input" is not a file input');
	}
	const dispatch = (): void => {
		const transfer = new DataTransfer();
		for (const item of files) {
			transfer.items.add(new File([item.text], item.name, { type: item.mime }));
		}
		input.files = transfer.files;
		input.dispatchEvent(new Event("change", { bubbles: true }));
	};
	const uploaded = (): true | null =>
		files.every((file) => attachmentChip(file.name) !== null) ? true : null;
	const names = files.map((file) => file.name).join(", ");
	dispatch();
	try {
		await waitForCondition(uploaded, `attachments ${names} did not appear`, 1200);
	} catch {
		// Retry only when no chip exists; a browser can drop the first synthetic file change.
		dispatch();
		await waitForCondition(uploaded, `attachments ${names} did not appear`);
	}
}

export function attachmentChip(name: string): HTMLElement | null {
	const chips = document.querySelectorAll("[data-testid^='attachment-']");
	for (const chip of chips) {
		if (!(chip instanceof HTMLElement)) continue;
		const label = chip.querySelector(".nm");
		if ((label?.textContent ?? "").trim() === name) return chip;
	}
	return null;
}

export async function waitForAttachment(name: string, status: string): Promise<HTMLElement> {
	return waitForCondition(() => {
		const chip = attachmentChip(name);
		return chip !== null && chip.dataset.status === status ? chip : null;
	}, `attachment ${name} did not become ${status}`);
}

export function clickRemoveAttachment(name: string): void {
	const chip = attachmentChip(name);
	const button = chip?.querySelector("button");
	if (button instanceof HTMLButtonElement) button.click();
}

export async function openPicker(kind: "model" | "agent"): Promise<HTMLElement> {
	const wideChip = findTestId(kind === "agent" ? "agent-chip" : "model-chip");
	if (wideChip !== null) {
		wideChip.click();
		return waitForTestId(kind === "agent" ? "agent-popover" : "model-popover");
	}
	await clickTestId("composer-summary-chip");
	return waitForTestId("composer-sheet");
}

export async function openCombinedSheetIfCompact(): Promise<void> {
	const chip = findTestId("composer-summary-chip");
	if (chip === null) return;
	chip.click();
	await waitForTestId("composer-sheet");
}
