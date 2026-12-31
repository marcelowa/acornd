import { defaultGateways, defaultSlice8UpdateStatus, type FakeGatewayOptions } from "./fakeGateway";
import { cloneFixture, wireFixtures } from "./wireFixtures";

export { cloneFixture, wireFixtures } from "./wireFixtures";

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export interface ConsoleFixtureOptions {
	hidden?: boolean | undefined;
	empty?: boolean | undefined;
	opening?: boolean | undefined;
	offline?: boolean | undefined;
}

function normalizeVisible(state: Record<string, unknown>): void {
	const conversation = recordOf(state.conversation);
	if (Object.keys(conversation).length > 0)
		state.conversation = { ...conversation, hidden: false };
	if (Array.isArray(state.conversations)) {
		state.conversations = state.conversations.map((item) => {
			const entry = recordOf(item);
			return Object.keys(entry).length === 0 ? item : { ...entry, hidden: false };
		});
	}
}

function stateWithWorkspaceStatus(
	state: Record<string, unknown>,
	status: string,
	stage: string,
): void {
	const workspace = recordOf(state.workspace);
	if (Object.keys(workspace).length > 0) {
		state.workspace = { ...workspace, status, stage };
	}
	if (Array.isArray(state.workspaces)) {
		state.workspaces = state.workspaces.map((item) => {
			const entry = recordOf(item);
			return Object.keys(entry).length === 0 ? item : { ...entry, status, stage };
		});
	}
}

/** Console fixture variants built from fixtures/wire/state.json and desktop/testdata/view.json. */
export function consoleFixture(options: ConsoleFixtureOptions = {}): FakeGatewayOptions {
	const state = cloneFixture(wireFixtures.state) as Record<string, unknown>;
	if (!options.hidden) normalizeVisible(state);
	// A pending request opens the secret card; the stories that want one set it themselves.
	delete state.pending;
	if (options.empty === true) {
		state.conversations = [];
		delete state.conversation;
		delete state.draft;
	}
	if (options.opening === true) stateWithWorkspaceStatus(state, "opening", "attaching");
	const workspaceName =
		typeof recordOf(state.workspace).name === "string"
			? String(recordOf(state.workspace).name)
			: "home";
	const entries = cloneFixture(wireFixtures.view.entries ?? []);
	const update = recordOf(state.update);
	const gateways = cloneFixture(defaultGateways).map((gateway) =>
		options.offline === true && gateway.id === "coding"
			? { ...gateway, state: "offline" as const }
			: gateway,
	);
	const activeId = gateways[0]?.id ?? "coding";
	return {
		gateways,
		activeId,
		...(options.offline === true ? { outcomes: { [activeId]: "offline" } } : {}),
		...(options.opening === true ? { gates: [`load_workspace:${workspaceName}`] } : {}),
		workspaceStates: { [workspaceName]: state },
		...(options.opening === true
			? { workspaceStatuses: { [workspaceName]: { status: "opening", stage: "attaching" } } }
			: {}),
		entries: { [`${workspaceName}/7`]: entries },
		snapshot: { version: "0.1.0-journey", view: cloneFixture(wireFixtures.view) },
		session: { setup: false, signedIn: true, email: "marcelo@waisman.dev" },
		slice8: { updateStatus: { ...defaultSlice8UpdateStatus, ...update } },
	};
}

export interface FixtureCatalogEntry {
	description: string;
	sources: string[];
	workspace?: string;
	create: () => FakeGatewayOptions;
}

export const fixtureCatalog = {
	"console-default": {
		description: "Console session open with the recorded transcript from the view fixture.",
		sources: ["fixtures/wire/state.json", "desktop/testdata/view.json"],
		workspace: "home",
		create: () => consoleFixture(),
	},
	"console-hidden": {
		description:
			"The fixture's only conversation (id 7) is hidden, as recorded by the gateway.",
		sources: ["fixtures/wire/state.json", "desktop/testdata/view.json"],
		workspace: "home",
		create: () => consoleFixture({ hidden: true }),
	},
	"console-empty": {
		description: "The fixture workspace with no conversations.",
		sources: ["fixtures/wire/state.json", "desktop/testdata/view.json"],
		workspace: "home",
		create: () => consoleFixture({ empty: true }),
	},
	"console-opening": {
		description: "The fixture workspace opening at the attaching stage.",
		sources: ["fixtures/wire/state.json", "desktop/testdata/view.json"],
		workspace: "home",
		create: () => consoleFixture({ opening: true }),
	},
	"console-offline": {
		description: "The fixture console on an offline gateway.",
		sources: [
			"fixtures/wire/state.json",
			"desktop/testdata/view.json",
			"tests/journeys/fake-gateway.ts default gateways",
		],
		workspace: "home",
		create: () => consoleFixture({ offline: true }),
	},
	"test-defaults": {
		description: "The fake gateway defaults the Playwright journeys already use.",
		sources: [
			"fixtures/wire/commands.json",
			"fixtures/wire/frames.json",
			"fixtures/wire/state.json",
			"desktop/testdata/view.json",
			"tests/journeys/fake-gateway.ts",
		],
		create: () => ({}),
	},
} satisfies Record<string, FixtureCatalogEntry>;

export type StoryFixtureName = keyof typeof fixtureCatalog;
export type StoryFixture = StoryFixtureName | FakeGatewayOptions;

export interface ResolvedStoryFixture {
	options: FakeGatewayOptions;
	workspace?: string | undefined;
}

export function resolveStoryFixture(fixture: StoryFixture | undefined): ResolvedStoryFixture {
	if (typeof fixture === "string") {
		const entry: FixtureCatalogEntry = fixtureCatalog[fixture];
		return {
			options: entry.create(),
			...(entry.workspace === undefined ? {} : { workspace: entry.workspace }),
		};
	}
	if (fixture !== undefined) return { options: fixture };
	const entry: FixtureCatalogEntry = fixtureCatalog["console-default"];
	return {
		options: entry.create(),
		...(entry.workspace === undefined ? {} : { workspace: entry.workspace }),
	};
}
