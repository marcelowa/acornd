import viewFixtureJson from "../../../desktop/testdata/view.json";
import stateFixtureJson from "../../../fixtures/wire/state.json";
import type {
	AppBridge,
	GatewayEvent,
	Host,
	InputCapabilities,
	LayoutMode,
	UpdateStatus,
} from "../bridge";
import { createPreviewBridge } from "../bridgePreview";
import { defaultHostCapabilities } from "../capabilities";

export type InputPreset = "mouse" | "touch" | "hybrid";
export type StoryTheme = "dark" | "light";
export type ConsoleFrame = "default" | "empty" | "opening" | "offline" | "hidden";

export interface StoryGlobals {
	layout: LayoutMode;
	input: InputPreset;
	host: Host;
	theme: StoryTheme;
}

export const defaultGlobals: StoryGlobals = {
	layout: "wide",
	input: "mouse",
	host: "desktop",
	theme: "dark",
};

export function normalizeStoryGlobals(raw: Record<string, unknown>): StoryGlobals {
	const layout = raw.layout === "compact" || raw.layout === "wide" ? raw.layout : "wide";
	const input =
		raw.input === "touch" || raw.input === "hybrid" || raw.input === "mouse"
			? raw.input
			: "mouse";
	const host =
		raw.host === "mobile" || raw.host === "web" || raw.host === "desktop"
			? raw.host
			: "desktop";
	const theme = raw.theme === "light" || raw.theme === "dark" ? raw.theme : "dark";
	return { layout, input, host, theme };
}

export function inputCapabilitiesFor(preset: InputPreset): InputCapabilities {
	switch (preset) {
		case "mouse":
			return { touch: false, hover: true, pointer: "fine" };
		case "touch":
			return { touch: true, hover: false, pointer: "coarse" };
		case "hybrid":
			return { touch: true, hover: true, pointer: "fine" };
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

function clone<T>(value: T): T {
	return structuredClone(value);
}

const baseState: Record<string, unknown> = recordOf(stateFixtureJson);
const fixtureView: Record<string, unknown> = recordOf(viewFixtureJson);
const fixtureUpdate: Record<string, unknown> = recordOf(baseState.update);
const fixtureEntries: unknown[] = Array.isArray(fixtureView.entries) ? fixtureView.entries : [];

function stateFor(frame: ConsoleFrame): Record<string, unknown> {
	if (frame === "empty") {
		const state = clone(baseState);
		state.conversations = [];
		delete state.conversation;
		delete state.draft;
		return state;
	}
	if (frame === "hidden") return clone(baseState);
	const state = clone(baseState);
	const conversation = recordOf(state.conversation);
	if (Object.keys(conversation).length > 0) {
		conversation.hidden = false;
		state.conversation = conversation;
	}
	if (Array.isArray(state.conversations)) {
		state.conversations = state.conversations.map((item) => {
			const entry = recordOf(item);
			return Object.keys(entry).length === 0 ? item : { ...entry, hidden: false };
		});
	}
	return state;
}

function workspaceNameOf(state: Record<string, unknown>): string {
	const workspace = recordOf(state.workspace);
	return typeof workspace.name === "string" && workspace.name !== "" ? workspace.name : "home";
}

function gatewayKind(host: Host): "tauri" | "web" {
	return host === "desktop" ? "tauri" : "web";
}

export interface ConsoleStoryOptions {
	globals: StoryGlobals;
	frame?: ConsoleFrame | undefined;
}

function clearProductStorage(): void {
	const keys: string[] = [];
	for (let index = 0; index < window.localStorage.length; index += 1) {
		const key = window.localStorage.key(index);
		if (key !== null && key.startsWith("acornd.")) keys.push(key);
	}
	for (const key of keys) window.localStorage.removeItem(key);
}

function installStorage(
	globals: StoryGlobals,
	frame: ConsoleFrame,
	state: Record<string, unknown>,
): void {
	clearProductStorage();
	window.localStorage.setItem("acornd.ui.theme", JSON.stringify(globals.theme));
	window.localStorage.setItem("acornd.ui.workspace", JSON.stringify(workspaceNameOf(state)));
	if (frame === "offline") {
		window.localStorage.setItem(
			"acornd.gateways.v1",
			JSON.stringify({
				activeId: "coding",
				gateways: [
					{
						id: "coding",
						name: "coding",
						address: "https://coding.tailed76ef.ts.net",
						state: "offline",
						email: "marcelo@waisman.dev",
					},
				],
			}),
		);
	}
}

function conversationFor(
	state: Record<string, unknown>,
	conversation: string,
): Record<string, unknown> {
	const active = recordOf(state.conversation);
	if (typeof active.id === "string" && active.id === conversation) return active;
	const conversations = Array.isArray(state.conversations) ? state.conversations : [];
	for (const item of conversations) {
		const entry = recordOf(item);
		if (entry.id === conversation) return entry;
	}
	return { id: conversation, title: "Conversation", root: true };
}

export function createConsoleStoryBridge(options: ConsoleStoryOptions): AppBridge {
	const { globals, frame = "default" } = options;
	const capabilities = defaultHostCapabilities(globals.host);
	const inputCapabilities = inputCapabilitiesFor(globals.input);
	const preview = createPreviewBridge({
		capabilities,
		inputCapabilities,
		layout: globals.layout,
	});
	const state = stateFor(frame);
	const baseKind = gatewayKind(globals.host);
	const frameDocs = recordOf(fixtureView.docs);

	const bridge: AppBridge = {
		...preview,
		kind: baseKind,
		async probeGateway(address: string) {
			if (address.trim() === "") throw new Error("Address is required");
			return {
				setup: false,
				email: "marcelo@waisman.dev",
				signedIn: true,
				verified: true,
			};
		},
		async updateStatus(): Promise<UpdateStatus> {
			const status = await preview.updateStatus();
			// The story's state fixture is the only build truth. A different current build here
			// looks like an update finished and makes the app reload itself in a loop.
			return {
				...status,
				...(typeof fixtureUpdate.current === "string"
					? { current: fixtureUpdate.current }
					: {}),
				...(typeof fixtureUpdate.latest === "string"
					? { latest: fixtureUpdate.latest }
					: {}),
				...(typeof fixtureUpdate.available === "boolean"
					? { available: fixtureUpdate.available }
					: {}),
				...(typeof fixtureUpdate.failed === "string"
					? { failed: fixtureUpdate.failed }
					: {}),
				...(typeof fixtureUpdate.restartRequired === "boolean"
					? { restartRequired: fixtureUpdate.restartRequired }
					: {}),
			};
		},
		async listWorkspaces() {
			const workspaces = Array.isArray(state.workspaces) ? state.workspaces : [];
			const workspacesDir =
				typeof state.workspacesDir === "string" ? state.workspacesDir : "";
			return { workspacesDir, workspaces: clone(workspaces) };
		},
		async loadWorkspaceStatus() {
			if (frame === "opening") return { status: "opening", stage: "attaching" };
			const workspace = recordOf(state.workspace);
			const status = typeof workspace.status === "string" ? workspace.status : "ready";
			const stage = typeof workspace.stage === "string" ? workspace.stage : undefined;
			return { status, ...(stage === undefined ? {} : { stage }) };
		},
		async loadWorkspace() {
			if (frame === "opening") return new Promise<unknown>(() => {});
			return clone(state);
		},
		async loadEntries() {
			return { entries: clone(fixtureEntries), hasMore: false };
		},
		async subscribeGateway(
			workspace: string,
			conversation: string,
			_lazy: boolean,
			handler: (event: GatewayEvent) => void,
		): Promise<() => void> {
			if (frame === "opening" || frame === "offline" || frame === "empty") return () => {};
			const emit = (): void => {
				handler({
					kind: "state",
					workspace,
					conversation,
					data: clone(state),
				});
				handler({
					kind: "frame",
					workspace,
					conversation,
					data: {
						type: "view",
						conversationId: conversation,
						seq: 1,
						pages: true,
						value: {
							conversation: clone(conversationFor(state, conversation)),
							docs: clone(frameDocs),
							entries: clone(fixtureEntries),
						},
					},
				});
			};
			const timer = window.setTimeout(emit, 0);
			return () => {
				window.clearTimeout(timer);
			};
		},
	};
	return bridge;
}

export function installConsoleStory(options: ConsoleStoryOptions): AppBridge {
	const frame = options.frame ?? "default";
	const state = stateFor(frame);
	installStorage(options.globals, frame, state);
	const bridge = createConsoleStoryBridge(options);
	window.__ACORND_TEST_BRIDGE__ = bridge;
	document.documentElement.dataset.theme = options.globals.theme;
	return bridge;
}
