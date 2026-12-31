import type {
	SupportBundleReceipt,
	WorkspaceEngineInfo,
	WorkspaceEntry,
	WorkspaceSupportPreview,
} from "../../../bridge";
import {
	defaultSlice8Engines,
	defaultSlice8SupportPreview,
	defaultSlice8Workspaces,
	defaultSlice8WorkspacesDir,
	type FakeGatewayOptions,
	type FakeSlice8Config,
} from "../../../storybook/fakeGateway";
import { cloneFixture, consoleFixture } from "../../../storybook/fixtures";

export function workspaces(): WorkspaceEntry[] {
	return cloneFixture(defaultSlice8Workspaces);
}

export function engines(): WorkspaceEngineInfo[] {
	return cloneFixture(defaultSlice8Engines);
}

export function workspaceNamed(
	name: string,
	list: WorkspaceEntry[] = workspaces(),
): WorkspaceEntry {
	const found = list.find((workspace) => workspace.name === name);
	if (found === undefined) throw new Error(`Workspace fixture "${name}" is missing`);
	return found;
}

/** Build a story-local workspace variant from a canonical default row. */
export function workspaceVariant(
	template: string,
	name: string,
	patch: Partial<WorkspaceEntry> = {},
): WorkspaceEntry {
	return {
		...workspaceNamed(template),
		name,
		title: name,
		path: `${defaultSlice8WorkspacesDir}/${name}`,
		...patch,
	};
}

/** The engine set the parity journey uses: microVM downloads, host is refused. */
export function createEngines(): WorkspaceEngineInfo[] {
	const list = engines();
	const microVm = list.find((engine) => engine.name === "microsandbox");
	if (microVm !== undefined) {
		microVm.installed = false;
		microVm.problem = "";
	}
	list.push({
		name: "host",
		default: false,
		isolated: false,
		installed: true,
		version: "",
		substitutes: false,
		problem: "not isolated",
	});
	return list;
}

export function supportPreview(
	overrides: Partial<WorkspaceSupportPreview> = {},
): WorkspaceSupportPreview {
	return { ...cloneFixture(defaultSlice8SupportPreview), ...overrides };
}

export interface WorkspacesFixtureInput {
	workspaces?: WorkspaceEntry[] | undefined;
	engines?: WorkspaceEngineInfo[] | undefined;
	supportPreview?: WorkspaceSupportPreview | undefined;
	supportReceipt?: SupportBundleReceipt | undefined;
	errors?: FakeSlice8Config["errors"] | undefined;
	workspaceStates?: Record<string, unknown> | undefined;
	overrides?: FakeGatewayOptions["overrides"] | undefined;
}

export function workspacesFixture(input: WorkspacesFixtureInput = {}): FakeGatewayOptions {
	const base = consoleFixture();
	const slice8: FakeSlice8Config = { ...(base.slice8 ?? {}) };
	if (input.workspaces !== undefined) slice8.workspaces = cloneFixture(input.workspaces);
	if (input.engines !== undefined) slice8.engines = cloneFixture(input.engines);
	if (input.supportPreview !== undefined) {
		slice8.supportPreview = cloneFixture(input.supportPreview);
	}
	if (input.supportReceipt !== undefined) {
		slice8.supportReceipt = cloneFixture(input.supportReceipt);
	}
	if (input.errors !== undefined) slice8.errors = { ...input.errors };
	const listingWorkspaces = input.workspaces ?? workspaces();
	const listingEngines = input.engines ?? engines();
	return {
		...base,
		workspaceList: {
			workspacesDir: slice8.workspacesDir ?? defaultSlice8WorkspacesDir,
			workspaces: cloneFixture(listingWorkspaces),
			engines: cloneFixture(listingEngines),
		},
		...(input.workspaceStates === undefined ? {} : { workspaceStates: input.workspaceStates }),
		...(input.overrides === undefined ? {} : { overrides: input.overrides }),
		slice8,
	};
}
