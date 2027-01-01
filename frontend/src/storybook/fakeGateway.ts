import type {
	AccountPasskey,
	AccountPasskeysAnswer,
	AgentsData,
	AppBridge,
	ConnectInput,
	ConnectResult,
	DefaultsState,
	DesktopHandoffAction,
	DesktopHandoffDecision,
	DesktopHandoffInfo,
	DesktopHandoffStart,
	DesktopHandoffStatus,
	DoorReport,
	EntryPage,
	Gateway,
	GatewayEvent,
	GatewayEventKind,
	GatewayInfo,
	GatewayPatch,
	GatewayState,
	GatewayStore,
	Host,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
	Person,
	PeopleAnswer,
	PasskeyCredentialOptions,
	PasskeyHandoffPoll,
	PasskeyHandoffRequest,
	PersonLinkAnswer,
	ProviderAuthEvent,
	ProviderAuthPayload,
	ProviderAuthType,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RunFinishedNotice,
	SecretNeededNotice,
	RunRow,
	RunsAnswer,
	SecretsAnswer,
	SecretAnswerInput,
	SecretRemoveInput,
	SecretMeta,
	SessionDevice,
	SessionDevicesAnswer,
	SessionInfo,
	SlashCommand,
	ShellSnapshot,
	SupportBundleReceipt,
	UpdateRelease,
	UpdateStatus,
	WindowName,
	WorkspaceEngineInfo,
	WorkspaceEntry,
	WorkspacesListing,
	WorkspaceSupportPreview,
} from "../bridge";
import { cloneFixture, wireFixtures } from "./wireFixtures";
import type { WireView } from "../wire";
import {
	defaultHostCapabilities,
	defaultInputCapabilities,
	normalizeHostCapabilities,
	normalizeInputCapabilities,
} from "../capabilities";

const defaultSnapshot: ShellSnapshot = {
	version: "0.1.0-journey",
	view: cloneFixture(wireFixtures.view),
};

export const defaultGateways: Gateway[] = [
	{
		id: "coding",
		name: "coding",
		address: "https://coding.tailed76ef.ts.net",
		state: "connected",
		email: "marcelo@waisman.dev",
	},
	{
		id: "home",
		name: "home",
		address: "http://192.168.50.86:7777",
		state: "saved",
		email: "marcelo@waisman.dev",
	},
	{
		id: "studio",
		name: "studio",
		address: "http://100.83.134.125:7777",
		state: "offline",
	},
];

export interface RecordedCall {
	method: string;
	args: unknown[];
}

export interface FakeConnectErrors {
	addressRequired: string;
	tokenRequired: string;
	unreachable: string;
	badToken: string;
	badPassword: string;
}

export interface FakeStreamScript {
	delayMs: number;
	kind: GatewayEventKind;
	data: unknown;
	once?: boolean;
	minSubscription?: number;
}

export interface FakeProviderAuthScript {
	delayMs?: number;
	immediate?: boolean;
	event?: ProviderAuthEvent;
	streamError?: string;
}

export interface FakeConversationEvent {
	delayMs?: number;
	kind: "state" | "frame";
	statePatch?: {
		running?: boolean;
		title?: string;
		cost?: number;
		tokens?: number;
		updatedAt?: number;
	};
	data?: unknown;
	value?: unknown;
	acornd?: unknown;
}

export type FakeSessionMethod =
	| "signIn"
	| "signInPassword"
	| "signInPasskey"
	| "signInToken"
	| "verifySession"
	| "verifySessionPasskey"
	| "listSessions"
	| "revokeSession"
	| "signOutAll"
	| "changePassword"
	| "redeemLink"
	| "redeemLinkPasskey"
	| "listPasskeys"
	| "addPasskey"
	| "renamePasskey"
	| "removePasskey"
	| "signOut";

export interface FakeSessionConfig {
	setup?: boolean;
	email?: string;
	signedIn?: boolean;
	setupCode?: string;
	claimed?: boolean;
	probeError?: string | undefined;
	linkEmail?: string;
	linkError?: string;
	devices?: SessionDevice[] | undefined;
	passkeys?: AccountPasskey[] | undefined;
	passkeysAvailable?: boolean | undefined;
	password?: string | undefined;
	stepUpRequired?: boolean | undefined;
	errors?: Partial<Record<FakeSessionMethod, string>> | undefined;
}

export interface FakeClaimErrors {
	wrongCode: string;
	badEmail: string;
	alreadyClaimed: string;
	unreachable: string;
}

export interface FakeRemoteConfig {
	status?: unknown;
	statusError?: string;
	preview?: unknown;
	previewError?: string;
	apply?: unknown;
	applyError?: string;
	enable?: unknown;
	enableError?: string;
	check?: unknown;
	checkError?: string;
}

export type FakeSlice8Method =
	| "createWorkspace"
	| "updateWorkspace"
	| "removeWorkspace"
	| "addWorkspaceMember"
	| "removeWorkspaceMember"
	| "workspaceSupportPreview"
	| "downloadWorkspaceSupport"
	| "workspaceListing"
	| "listRuns"
	| "setWorkspaceDefaultModel"
	| "setWorkspaceDefaultThinking"
	| "setWorkspaceDefaultAgent"
	| "workspaceAgents"
	| "reloadAgents"
	| "listSecrets"
	| "putSecret"
	| "rotateSecret"
	| "deleteSecret"
	| "listPeople"
	| "addPerson"
	| "createInviteLink"
	| "createResetLink"
	| "revokePersonSessions"
	| "revokePerson"
	| "restorePerson"
	| "setPersonModels"
	| "setPersonCanCreate"
	| "updateStatus"
	| "updateReleases"
	| "updateRelease"
	| "updateNotes"
	| "checkUpdate"
	| "applyUpdate"
	| "restartUpdate"
	| "rollbackUpdate"
	| "setUpdateSettings";

export interface FakeSlice8Config {
	workspacesDir?: string | undefined;
	workspaces?: WorkspaceEntry[] | undefined;
	engines?: WorkspaceEngineInfo[] | undefined;
	supportPreview?: WorkspaceSupportPreview | undefined;
	supportPath?: string | undefined;
	supportReceipt?: SupportBundleReceipt | undefined;
	runs?: RunRow[] | undefined;
	agentsData?: AgentsData | undefined;
	defaultsState?: unknown;
	secrets?: Partial<SecretsAnswer> | undefined;
	people?: Person[] | PeopleAnswer | undefined;
	updateStatus?: Partial<UpdateStatus> | undefined;
	releases?: UpdateRelease[] | undefined;
	releaseNotes?: Record<string, string> | undefined;
	swapOnRestart?: boolean | undefined;
	errors?: Partial<Record<FakeSlice8Method, string>> | undefined;
	delayMs?: Partial<Record<string, number>> | undefined;
}

export interface FakeHandoffConfig {
	mode?: "connected" | "cancelled" | "error";
	pendingPolls?: number;
	error?: string;
	beginError?: string;
	label?: string;
	expiresAt?: string;
	infoError?: string;
	decisionError?: string;
	infoStatus?: DesktopHandoffStatus;
}

/** One bridge method override shared by journeys and Storybook states. */
export interface FakeMethodOverride {
	delayMs?: number | undefined;
	gate?: string | boolean | undefined;
	error?: string | undefined;
	empty?: boolean | undefined;
}

export type FakeGatewayMethod =
	| "loadWorkspace"
	| "loadWorkspaceStatus"
	| "loadEntries"
	| "listWorkspaces"
	| "workspaceListing"
	| "listRuns"
	| "workspaceAgents"
	| "reloadAgents"
	| "listSecrets"
	| "listPeople"
	| "remoteStatus"
	| "remotePreview"
	| "remoteApply"
	| "remoteEnable"
	| "remoteCheck"
	| "updateStatus"
	| "updateReleases"
	| "updateRelease"
	| "updateNotes"
	| "checkUpdate"
	| "applyUpdate"
	| "rollbackUpdate"
	| "listSessions"
	| "listPasskeys"
	| "providerCatalog"
	| "providerAllowlist";

export interface FakeGatewayConfig {
	kind: "preview" | "tauri" | "web";
	capabilities: HostCapabilities;
	inputCapabilities: InputCapabilities;
	layout: LayoutMode;
	gateways: Gateway[];
	activeId: string;
	savedGateway: GatewayInfo | null;
	email: string;
	snapshot: ShellSnapshot;
	snapshots: Record<string, WireView>;
	outcomes: Record<string, GatewayState>;
	switchDelayMs: number;
	addDelayMs: number;
	checkDelayMs: number;
	gates: string[];
	workspaceList: unknown | null;
	workspaceStates: Record<string, unknown>;
	gatewayWorkspaceStates: Record<string, Record<string, unknown>>;
	gatewayWorkspaceLists: Record<string, unknown>;
	gatewayEntries: Record<string, Record<string, unknown[]>>;
	workspaceStatuses: Record<string, unknown | unknown[]>;
	loadWorkspaceErrors: Record<string, string>;
	updateErrors: Record<string, string>;
	providerCatalog: unknown | null;
	providerAllowlist: Record<string, string[]>;
	providerState: unknown | null;
	providerAuthScripts: Record<string, FakeProviderAuthScript[]>;
	providerCatalogAfterRefresh: unknown | null;
	providerStateAfterRefresh: unknown | null;
	providerErrors: Record<string, string>;
	providerStartErrors: Record<string, string>;
	providerAuthDelayMs: number;
	sendScripts: Record<string, FakeConversationEvent[]>;
	abortScripts: Record<string, FakeConversationEvent[]>;
	conversationErrors: Record<string, string>;
	sendErrors: Record<string, string>;
	abortErrors: Record<string, string>;
	uploadErrors: Record<string, string>;
	withdrawErrors: Record<string, string>;
	entries: Record<string, unknown[]>;
	windowSize: number;
	streamDelayMs: number;
	streamEvents: Record<string, FakeStreamScript[]>;
	commands: SlashCommand[];
	secretErrors: { answer?: string; cancel?: string };
	connectErrors: FakeConnectErrors;
	session: FakeSessionConfig;
	claimErrors: FakeClaimErrors;
	remote: FakeRemoteConfig;
	overrides: Record<string, FakeMethodOverride | undefined>;
	slice8?: FakeSlice8Config;
	handoff: FakeHandoffConfig;
}

interface FakeGatewayControl {
	calls: RecordedCall[];
	emitMenu(name: string): void;
	emitLifecycle(event: LifecycleEvent): void;
	emitSessionLost(): void;
	setLayout(mode: LayoutMode): void;
	setInputCapabilities(input: Partial<InputCapabilities>): void;
	emitBack(): void;
	releaseGate(name: string): boolean;
}

export interface FakeGatewayOptions {
	kind?: "preview" | "tauri" | "web";
	host?: Host;
	capabilities?: Partial<HostCapabilities>;
	inputCapabilities?: Partial<InputCapabilities>;
	input?: Partial<InputCapabilities>;
	layout?: LayoutMode;
	gateways?: Gateway[];
	activeId?: string;
	savedGateway?: GatewayInfo | null;
	email?: string;
	snapshot?: ShellSnapshot;
	snapshots?: Record<string, WireView>;
	outcomes?: Record<string, GatewayState>;
	switchDelayMs?: number;
	addDelayMs?: number;
	checkDelayMs?: number;
	gates?: string[];
	workspaceList?: unknown;
	workspaceStates?: Record<string, unknown>;
	gatewayWorkspaceStates?: Record<string, Record<string, unknown>>;
	gatewayWorkspaceLists?: Record<string, unknown>;
	gatewayEntries?: Record<string, Record<string, unknown[]>>;
	workspaceStatuses?: Record<string, unknown | unknown[]>;
	loadWorkspaceErrors?: Record<string, string>;
	updateErrors?: Record<string, string>;
	providerCatalog?: unknown;
	providerAllowlist?: Record<string, string[]>;
	providerState?: unknown;
	providerAuthScripts?: Record<string, FakeProviderAuthScript[]>;
	providerCatalogAfterRefresh?: unknown;
	providerStateAfterRefresh?: unknown;
	providerErrors?: Record<string, string>;
	providerStartErrors?: Record<string, string>;
	providerAuthDelayMs?: number;
	sendScripts?: Record<string, FakeConversationEvent[]>;
	abortScripts?: Record<string, FakeConversationEvent[]>;
	conversationErrors?: Record<string, string>;
	sendErrors?: Record<string, string>;
	abortErrors?: Record<string, string>;
	uploadErrors?: Record<string, string>;
	withdrawErrors?: Record<string, string>;
	entries?: Record<string, unknown[]>;
	windowSize?: number;
	streamDelayMs?: number;
	streamEvents?: Record<string, FakeStreamScript[]>;
	commands?: SlashCommand[];
	secretErrors?: { answer?: string; cancel?: string };
	connectErrors?: Partial<FakeConnectErrors>;
	session?: FakeSessionConfig;
	claimErrors?: Partial<FakeClaimErrors>;
	remote?: FakeRemoteConfig;
	overrides?: Record<string, FakeMethodOverride | undefined>;
	slice8?: FakeSlice8Config;
	handoff?: FakeHandoffConfig;
}

export const defaultSlice8WorkspacesDir = "/home/marcelo/acornd/workspaces";

export const defaultSlice8Engines: WorkspaceEngineInfo[] = [
	{
		name: "bwrap",
		default: true,
		isolated: true,
		installed: true,
		version: "0.11.0",
		substitutes: true,
		problem: "",
	},
	{
		name: "youki",
		default: false,
		isolated: true,
		installed: true,
		version: "0.5.0",
		substitutes: true,
		problem: "",
	},
	{
		name: "microsandbox",
		default: false,
		isolated: true,
		installed: false,
		version: "",
		substitutes: true,
		problem: "needs /dev/kvm",
	},
];

export const defaultSlice8Workspaces: WorkspaceEntry[] = [
	{
		name: "personal",
		path: `${defaultSlice8WorkspacesDir}/personal`,
		title: "Personal",
		personal: true,
		kind: "personal",
		members: [{ email: "marcelo@waisman.dev", role: "owner" }],
		image: "",
		network: "on",
		private: false,
		keep_alive: false,
		engine: "bwrap",
		disable_vm_nesting: false,
		disable_devices: false,
		running: true,
		can_administer: true,
		status: "ready",
		stage: "",
		error: "",
	},
	{
		name: "acornd",
		path: `${defaultSlice8WorkspacesDir}/acornd`,
		title: "acornd",
		personal: false,
		kind: "room",
		members: [
			{ email: "marcelo@waisman.dev", role: "owner" },
			{ email: "sofia@example.com", role: "guest" },
		],
		image: "node:26-alpine",
		network: "on",
		private: true,
		keep_alive: false,
		engine: "bwrap",
		disable_vm_nesting: false,
		disable_devices: false,
		running: true,
		can_administer: true,
		status: "ready",
		stage: "",
		error: "",
	},
	{
		name: "site",
		path: `${defaultSlice8WorkspacesDir}/site`,
		title: "site",
		personal: false,
		kind: "room",
		members: [{ email: "marcelo@waisman.dev", role: "owner" }],
		image: "node:26-alpine",
		network: "on",
		private: false,
		keep_alive: true,
		engine: "youki",
		disable_vm_nesting: false,
		disable_devices: false,
		running: true,
		can_administer: true,
		status: "ready",
		stage: "",
		error: "",
	},
];

export const defaultSlice8SupportPreview: WorkspaceSupportPreview = {
	workspace: "acornd",
	created: "2026-12-17T14:02:11Z",
	files: [
		{ name: "workspace/state.json", size: 18432 },
		{ name: "workspace/worker.log", size: 210000 },
		{ name: "system/processes.txt", size: 4096 },
	],
	redactions: ["secret values", "home paths"],
	warnings: [],
};

export const defaultSlice8SupportPath = "/tmp/acornd-support-acornd.tar.gz";

export const defaultSlice8Runs: RunRow[] = [
	{
		workspace: "acornd",
		conversationId: "1",
		title: "Refactor the SSE hub",
		running: true,
		updatedAt: 1_798_000_000_000,
		tokens: 12300,
		cost: 0.42,
		model: "sonnet-4.5",
		thinking: "medium",
	},
	{
		workspace: "site",
		conversationId: "2",
		title: "Budget page: images",
		running: true,
		updatedAt: 1_797_999_940_000,
		tokens: 5400,
		cost: 0.19,
		model: "sonnet-4.5",
		thinking: "low",
	},
	{
		workspace: "site",
		conversationId: "3",
		title: "Nightly docs build",
		running: true,
		updatedAt: 1_797_999_880_000,
		tokens: 2100,
		cost: 0.08,
		model: "haiku-4.5",
		thinking: "medium",
	},
];

export const defaultSlice8AgentsData: AgentsData = {
	defaults: [
		{
			layer: "global",
			path: "/home/marcelo/.config/acornd/defaults.json",
			contributes: { model: "sonnet-4.5", thinking: "medium" },
		},
	],
	skills: [
		{ name: "go-tests", description: "Run Go tests and read failures" },
		{ name: "ui-check", description: "Check the console in a headless browser" },
	],
	agents: [
		{
			name: "general",
			description: "The agent every conversation has.",
			source: "built-in",
			layer: "built-in",
			resolved: {
				name: "general",
				description: "The agent every conversation has.",
				source: "built-in",
				model: "sonnet-4.5",
				thinking: "medium",
				instructions: "You are the general agent.",
				skills: ["go-tests", "ui-check"],
				allowTools: ["read", "bash", "edit", "write"],
				denyTools: [],
				guards: [
					{
						tool: "bash",
						arg: "command",
						pattern: "rm -rf",
						outside: false,
						reason: "never delete the workspace root",
					},
				],
				layers: [
					{
						layer: "built-in",
						path: "built-in",
						contributes: { model: "sonnet-4.5", thinking: "medium" },
					},
				],
			},
		},
		{
			name: "reviewer",
			description: "Reads a diff and writes notes, never edits.",
			source: "agents/reviewer.md",
			layer: "global",
			resolved: {
				name: "reviewer",
				description: "Reads a diff and writes notes, never edits.",
				source: "agents/reviewer.md",
				model: "sonnet-4.5",
				thinking: "high",
				instructions: "Review diffs and report findings without editing files.",
				skills: ["go-tests"],
				allowTools: ["read", "bash"],
				denyTools: ["edit", "write"],
				guards: [
					{
						tool: "bash",
						arg: "command",
						pattern: "git push",
						outside: false,
						reason: "never push from a review agent",
					},
				],
				layers: [
					{
						layer: "global",
						path: "agents/reviewer.md",
						contributes: { model: "sonnet-4.5", thinking: "high" },
					},
				],
			},
		},
	],
};

export const defaultSlice8DefaultsState: Record<string, unknown> = {
	workspaceDefaults: {},
	installDefaults: {
		model: { provider: "anthropic", modelId: "sonnet-4.5" },
		thinking: "medium",
		agent: "general",
	},
	defaultModel: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "medium" },
	defaultThinking: "medium",
	defaultAgent: "general",
	defaultsOrigin: { model: "install", thinking: "install", agent: "install" },
	defaults: [
		{
			layer: "global",
			path: "/home/marcelo/.config/acornd/defaults.json",
			contributes: { model: "anthropic/sonnet-4.5", thinking: "medium", agent: "general" },
		},
	],
	agents: [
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
	],
	skills: [
		{ name: "go-tests", description: "Run Go tests and read failures" },
		{ name: "ui-check", description: "Check the console in a headless browser" },
	],
	admin: true,
	role: "owner",
	can: {
		makeRoom: true,
		create: true,
		fork: true,
		hide: true,
		rename: true,
		model: true,
		administer: true,
	},
};

const defaultSecretWorkspacePath = `${defaultSlice8WorkspacesDir}/acornd`;

export const defaultSlice8Secrets: SecretsAnswer = {
	workspace: { name: "acornd", path: defaultSecretWorkspacePath },
	global: [
		{
			name: "GITHUB_TOKEN",
			description: "push to the repo and read issues",
			scope: "global",
			hosts: ["api.github.com"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_GITHUB_TOKEN",
			format: "ghp_ prefix",
			allowEnv: true,
			rotatedAt: "2026-12-10T09:00:00Z",
			overrides: false,
			overridden: false,
		},
		{
			name: "OPENAI_API_KEY",
			description: "model calls for the console",
			scope: "global",
			hosts: ["api.openai.com"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_OPENAI_API_KEY",
			format: "sk- prefix",
			allowEnv: false,
			rotatedAt: "2026-12-08T11:30:00Z",
			overrides: false,
			overridden: false,
		},
	],
	own: [
		{
			name: "NPM_TOKEN",
			description: "publish packages",
			scope: "workspace",
			workspace: defaultSecretWorkspacePath,
			hosts: ["registry.npmjs.org"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_NPM_TOKEN",
			allowEnv: false,
			rotatedAt: "2026-12-12T15:45:00Z",
			overrides: false,
			overridden: false,
		},
	],
	effective: [
		{
			name: "GITHUB_TOKEN",
			description: "push to the repo and read issues",
			scope: "global",
			hosts: ["api.github.com"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_GITHUB_TOKEN",
			format: "ghp_ prefix",
			allowEnv: true,
			rotatedAt: "2026-12-10T09:00:00Z",
			overrides: false,
			overridden: false,
			source: "global",
		},
		{
			name: "NPM_TOKEN",
			description: "publish packages",
			scope: "workspace",
			workspace: defaultSecretWorkspacePath,
			hosts: ["registry.npmjs.org"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_NPM_TOKEN",
			allowEnv: false,
			rotatedAt: "2026-12-12T15:45:00Z",
			overrides: false,
			overridden: false,
			source: "workspace",
		},
		{
			name: "OPENAI_API_KEY",
			description: "model calls for the console",
			scope: "global",
			hosts: ["api.openai.com"],
			substitution: { headers: true, query: false, body: false },
			placeholder: "$MSB_OPENAI_API_KEY",
			format: "sk- prefix",
			allowEnv: false,
			rotatedAt: "2026-12-08T11:30:00Z",
			overrides: false,
			overridden: false,
			source: "global",
		},
	],
};

export const defaultSlice8People: Person[] = [
	{
		email: "marcelo@waisman.dev",
		name: "Marcelo",
		role: "admin",
		state: "active",
		models: [],
		can_create: true,
		created: "2026-11-01",
		last_seen: "2026-12-17",
		has_password: true,
	},
	{
		email: "sofia@example.com",
		name: "Sofia",
		role: "member",
		state: "active",
		models: ["anthropic/sonnet-4.5", "openai/gpt-5.2"],
		can_create: true,
		created: "2026-11-20",
		last_seen: "2026-12-16",
		has_password: true,
	},
	{
		email: "guest@example.com",
		name: "Guest",
		role: "member",
		state: "invited",
		models: ["anthropic/haiku-4.5"],
		can_create: false,
		created: "2026-12-15",
		has_password: false,
	},
];

export const defaultSlice8UpdateStatus: UpdateStatus = {
	current: "v0.14.2",
	latest: "v0.14.4",
	notes: "- Faster transcript paging\n- Secrets proxy retries\n- Fix workspace wake race",
	channel: "releases",
	autoCheck: true,
	checking: false,
	downloadSize: 42_000_000,
	workerSize: 12_000_000,
	available: true,
	failed: "",
	restartRequired: false,
	backups: [],
	runsActive: true,
	runs: [
		{ workspace: "acornd", runs: 2 },
		{ workspace: "site", runs: 1 },
	],
};

export const defaultSlice8Releases: UpdateRelease[] = [
	{
		tag: "v0.15.0-rc.1",
		name: "v0.15.0-rc.1",
		notes: "- Preview build",
		publishedAt: "2026-12-16T09:00:00Z",
		prerelease: true,
		downloadSize: 43_000_000,
		workerSize: 12_000_000,
		relation: "newer",
	},
	{
		tag: "v0.14.4",
		name: "v0.14.4",
		notes: "- Faster transcript paging\n- Secrets proxy retries\n- Fix workspace wake race",
		publishedAt: "2026-12-14T09:00:00Z",
		prerelease: false,
		downloadSize: 42_000_000,
		workerSize: 12_000_000,
		relation: "newer",
	},
	{
		tag: "v0.14.3",
		name: "v0.14.3",
		notes: "- Remote access details",
		publishedAt: "2026-12-10T09:00:00Z",
		prerelease: false,
		downloadSize: 42_000_000,
		workerSize: 12_000_000,
		relation: "newer",
	},
	{
		tag: "v0.14.2",
		name: "v0.14.2",
		notes: "- Current build",
		publishedAt: "2026-12-01T09:00:00Z",
		prerelease: false,
		downloadSize: 42_000_000,
		workerSize: 12_000_000,
		relation: "running",
	},
];

export const defaultSlice8Config: FakeSlice8Config = {
	workspacesDir: defaultSlice8WorkspacesDir,
	workspaces: defaultSlice8Workspaces,
	engines: defaultSlice8Engines,
	supportPreview: defaultSlice8SupportPreview,
	supportPath: defaultSlice8SupportPath,
	runs: defaultSlice8Runs,
	agentsData: defaultSlice8AgentsData,
	defaultsState: defaultSlice8DefaultsState,
	secrets: defaultSlice8Secrets,
	people: defaultSlice8People,
	updateStatus: defaultSlice8UpdateStatus,
	releases: defaultSlice8Releases,
	errors: {},
	delayMs: {},
};

export const slice8Defaults = defaultSlice8Config;

function cloneFakeValue<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function fakeRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function mergeDefaultsStateValue(base: unknown, override: unknown): unknown {
	if (override === undefined) return cloneFakeValue(base);
	const baseRecord = fakeRecord(base) ?? {};
	const overrideRecord = fakeRecord(override) ?? {};
	const baseWorkspaceDefaults = fakeRecord(baseRecord.workspaceDefaults) ?? {};
	const baseInstallDefaults = fakeRecord(baseRecord.installDefaults) ?? {};
	const overrideWorkspaceDefaults = fakeRecord(overrideRecord.workspaceDefaults) ?? {};
	const overrideInstallDefaults = fakeRecord(overrideRecord.installDefaults) ?? {};
	const baseCan = fakeRecord(baseRecord.can) ?? {};
	const overrideCan = fakeRecord(overrideRecord.can) ?? {};
	const merged: Record<string, unknown> = {
		...baseRecord,
		...overrideRecord,
		workspaceDefaults: { ...baseWorkspaceDefaults, ...overrideWorkspaceDefaults },
		installDefaults: { ...baseInstallDefaults, ...overrideInstallDefaults },
		can: { ...baseCan, ...overrideCan },
	};
	const defaultsOrigin = overrideRecord.defaultsOrigin ?? overrideRecord.origins;
	if (defaultsOrigin !== undefined) merged.defaultsOrigin = defaultsOrigin;
	else if (overrideRecord.origins !== undefined) merged.defaultsOrigin = overrideRecord.origins;
	else if (baseRecord.defaultsOrigin === undefined && baseRecord.origins !== undefined) {
		merged.defaultsOrigin = baseRecord.origins;
	}
	if (typeof overrideRecord.canMakeRoom === "boolean" && overrideRecord.can === undefined) {
		merged.can = { ...baseCan, makeRoom: overrideRecord.canMakeRoom };
	}
	delete merged.origins;
	return merged;
}

function resolveSlice8Config(provided: FakeSlice8Config | undefined): FakeSlice8Config {
	const base = defaultSlice8Config;
	const incoming = provided ?? {};
	const secretsBase = base.secrets ?? {};
	const secretsIncoming = incoming.secrets ?? {};
	const people =
		incoming.people === undefined
			? base.people
			: Array.isArray(incoming.people)
				? incoming.people
				: incoming.people.people;
	const mergedSecrets: Partial<SecretsAnswer> = {
		...(secretsBase.workspace === undefined ? {} : { workspace: secretsBase.workspace }),
		...(secretsIncoming.workspace === undefined
			? {}
			: { workspace: secretsIncoming.workspace }),
		global: secretsIncoming.global ?? secretsBase.global ?? [],
		own: secretsIncoming.own ?? secretsBase.own ?? [],
		effective: secretsIncoming.effective ?? secretsBase.effective ?? [],
	};
	return {
		workspacesDir: incoming.workspacesDir ?? base.workspacesDir,
		workspaces: incoming.workspaces ?? base.workspaces,
		engines: incoming.engines ?? base.engines,
		supportPreview: {
			...(base.supportPreview ?? {
				workspace: "",
				created: "",
				files: [],
				redactions: [],
				warnings: [],
			}),
			...(incoming.supportPreview ?? {}),
		},
		supportPath: incoming.supportPath ?? base.supportPath,
		supportReceipt: incoming.supportReceipt ?? base.supportReceipt,
		runs: incoming.runs ?? base.runs,
		agentsData: incoming.agentsData ?? base.agentsData,
		defaultsState: mergeDefaultsStateValue(base.defaultsState, incoming.defaultsState),
		secrets: mergedSecrets,
		people,
		updateStatus: { ...(base.updateStatus ?? {}), ...(incoming.updateStatus ?? {}) },
		releases: incoming.releases ?? base.releases,
		releaseNotes: { ...(base.releaseNotes ?? {}), ...(incoming.releaseNotes ?? {}) },
		swapOnRestart: incoming.swapOnRestart ?? base.swapOnRestart,
		errors: { ...(incoming.errors ?? {}) },
		delayMs: { ...(incoming.delayMs ?? {}) },
	};
}

/**
 * Installed into the page before the app boots. It implements the same AppBridge contract
 * as the browser preview and Tauri shell, but replays scripted gateway states and records every
 * call so journeys can assert both visible state and the commands the app sent.
 */
export function initFakeGateway(config: FakeGatewayConfig): () => void {
	const STORAGE_KEY = "acornd.gateways.v1";
	const lifecycleAbort = new AbortController();
	const NEW_FLAG = "acornd.gateways.new";
	const calls: RecordedCall[] = [];
	const listeners = new Set<() => void>();
	const gatewayChangedHandlers = new Set<(info: GatewayInfo | null) => void>();
	const menuHandlers = new Set<(name: string) => void>();
	const onboardingHandlers = new Set<() => void>();
	const layoutHandlers = new Set<(mode: LayoutMode) => void>();
	const inputHandlers = new Set<(input: InputCapabilities) => void>();
	const lifecycleHandlers = new Set<(event: LifecycleEvent) => void>();
	const backHandlers = new Set<() => void>();
	const sessionLostHandlers = new Set<() => void>();
	const ONBOARDING_EVENT_KEY = "acornd.onboarding.finished";
	let layout: LayoutMode = config.layout;
	let input: InputCapabilities = clone(config.inputCapabilities);
	const capabilities: HostCapabilities = config.capabilities;
	let sessionSetup = config.session.setup ?? false;
	let sessionEmail = config.session.email ?? config.email;
	let sessionSignedIn = config.session.signedIn ?? false;
	let sessionVerified = sessionSignedIn && config.session.stepUpRequired !== true;
	const sessionErrors: Partial<Record<FakeSessionMethod, string>> = {
		...(config.session.errors ?? {}),
	};
	let sessionClaimed = config.session.claimed ?? false;
	let sessionDevices: SessionDevice[] = clone(
		config.session.devices ?? [
			{
				id: "dev-this",
				client: "desktop",
				label: "This computer",
				created: "2026-12-01T10:00:00Z",
				last_seen: "2026-12-23T12:00:00Z",
				expires_at: "2027-06-21T12:00:00Z",
				current: true,
			},
			{
				id: "dev-other",
				client: "mobile",
				label: "Phone",
				created: "2026-12-10T10:00:00Z",
				last_seen: "2026-12-22T12:00:00Z",
				expires_at: "2027-06-20T12:00:00Z",
				current: false,
			},
		],
	);
	const setupCode = config.session.setupCode ?? "K7QM-2XPD";
	const sessionPassword = config.session.password;
	let fakePasskeys: AccountPasskey[] = clone(
		config.session.passkeys ?? [
			{
				id: "pk-laptop",
				name: "Laptop",
				created: "2026-12-01T10:00:00Z",
				rp_id: "coding.tailed76ef.ts.net",
			},
		],
	);
	const passkeysAvailable = config.session.passkeysAvailable ?? config.kind !== "tauri";
	const handoffConfig = config.handoff ?? {};
	let pendingHandoff: { id: string; request: PasskeyHandoffRequest } | null = null;
	let handoffPolls = 0;
	let browserHandoffStatus: DesktopHandoffStatus = handoffConfig.infoStatus ?? "pending";

	function requireFakePasskeys(): void {
		if (!passkeysAvailable) throw new Error("passkeys are not available on this host");
	}

	function failSession(method: FakeSessionMethod): void {
		const message = sessionErrors[method];
		if (message !== undefined) throw new Error(message);
	}

	function requireRecent(): void {
		if (!sessionSignedIn || sessionVerified) return;
		const error = new Error(
			"confirm your password to continue: this action needs a recent sign-in",
		) as Error & { status: number; code: string };
		error.status = 403;
		error.code = "step_up_required";
		throw error;
	}
	const slashCommands: SlashCommand[] = clone(config.commands ?? []);

	function clone<T>(value: T): T {
		return JSON.parse(JSON.stringify(value)) as T;
	}

	function sessionDocument(): SessionInfo {
		return {
			setup: sessionSetup,
			email: sessionEmail,
			signedIn: sessionSignedIn,
			verified: sessionVerified,
		};
	}

	async function acceptToken(secret: string): Promise<SessionInfo> {
		const value = secret.trim();
		if (value === "") throw new Error(config.connectErrors.tokenRequired);
		if (value.toLowerCase() === "wrong") throw new Error(config.connectErrors.badToken);
		sessionSignedIn = true;
		sessionVerified = true;
		if (sessionEmail === "") sessionEmail = config.email;
		return sessionDocument();
	}

	function record(method: string, ...args: unknown[]): void {
		calls.push({ method, args });
	}

	const gateWaiters = new Map<string, Array<() => void>>();

	async function passGate(name: string, forced = false): Promise<void> {
		if (!forced && !config.gates.includes(name)) return;
		await new Promise<void>((resolve) => {
			const waiters = gateWaiters.get(name) ?? [];
			waiters.push(resolve);
			gateWaiters.set(name, waiters);
		});
	}

	function releaseGateWaiters(name: string): boolean {
		const waiters = gateWaiters.get(name);
		if (waiters === undefined || waiters.length === 0) return false;
		gateWaiters.delete(name);
		for (const resolve of waiters) resolve();
		return true;
	}

	function snakeName(name: string): string {
		return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
	}

	function methodOverride(names: string[]): FakeMethodOverride | undefined {
		for (const name of names) {
			const direct = config.overrides[name];
			if (direct !== undefined) return direct;
			const snake = config.overrides[snakeName(name)];
			if (snake !== undefined) return snake;
		}
		return undefined;
	}

	async function prepareMethod(
		names: string | string[],
	): Promise<FakeMethodOverride | undefined> {
		const list = Array.isArray(names) ? names : [names];
		const override = methodOverride(list);
		if (override === undefined) return undefined;
		if (override.gate !== undefined && override.gate !== false) {
			const gate = typeof override.gate === "string" ? override.gate : (list[0] ?? "");
			await passGate(gate, true);
		}
		if (override.delayMs !== undefined && override.delayMs > 0) {
			await new Promise<void>((resolve) => {
				window.setTimeout(resolve, override.delayMs);
			});
		}
		if (override.error !== undefined) throw new Error(override.error);
		return override;
	}

	let remoteStatusData: unknown = clone(config.remote.status ?? { configured: false });

	const s8Config = config.slice8 ?? {};
	const s8Errors: Record<string, string | undefined> = {
		...(s8Config.errors ?? {}),
	};
	const s8DelayMs: Record<string, number | undefined> = {
		...(s8Config.delayMs ?? {}),
	};
	const s8WorkspacesDir = s8Config.workspacesDir ?? "";
	let s8Workspaces: WorkspaceEntry[] = clone(s8Config.workspaces ?? []);
	const s8Engines: WorkspaceEngineInfo[] = clone(s8Config.engines ?? []);
	const s8SupportPreview: WorkspaceSupportPreview = clone(
		s8Config.supportPreview ?? {
			workspace: "",
			created: "",
			files: [],
			redactions: [],
			warnings: [],
		},
	);
	const s8SupportPath = s8Config.supportPath ?? "";
	const s8SupportReceipt = s8Config.supportReceipt;
	const s8Runs: RunRow[] = clone(s8Config.runs ?? []);
	const s8AgentsData: AgentsData = clone(
		s8Config.agentsData ?? { defaults: [], skills: [], agents: [] },
	);
	let s8Secrets: SecretsAnswer = {
		workspace:
			s8Config.secrets?.workspace === undefined
				? undefined
				: clone(s8Config.secrets.workspace),
		global: clone(s8Config.secrets?.global ?? []),
		own: clone(s8Config.secrets?.own ?? []),
		effective: clone(s8Config.secrets?.effective ?? []),
	};
	let s8People: Person[] = Array.isArray(s8Config.people)
		? clone(s8Config.people)
		: s8Config.people !== undefined && Array.isArray(s8Config.people.people)
			? clone(s8Config.people.people)
			: [];
	let s8UpdateStatus: UpdateStatus = clone(s8Config.updateStatus ?? {});
	const s8Releases: UpdateRelease[] = clone(s8Config.releases ?? []);
	const s8ReleaseNotes: Record<string, string> = {
		...Object.fromEntries(
			(s8Config.releases ?? []).map((release) => [release.tag, release.notes]),
		),
		...(s8Config.releaseNotes ?? {}),
	};

	function s8Text(value: unknown, fallback = ""): string {
		return typeof value === "string" ? value : fallback;
	}

	function s8Bool(value: unknown, fallback = false): boolean {
		return typeof value === "boolean" ? value : fallback;
	}

	function s8Strings(value: unknown): string[] {
		if (!Array.isArray(value)) return [];
		return value.filter((item): item is string => typeof item === "string");
	}

	function s8Binding(raw: unknown): DefaultsState["defaultModel"] {
		const record = asRecord(raw);
		if (record === null) return undefined;
		const provider = s8Text(record.provider);
		const modelId = s8Text(record.modelId);
		if (provider === "" || modelId === "") return undefined;
		return {
			provider,
			modelId,
			thinkingLevel:
				typeof record.thinkingLevel === "string" ? record.thinkingLevel : undefined,
		};
	}

	function s8Scope(raw: unknown): DefaultsState["workspaceDefaults"] {
		const record = asRecord(raw) ?? {};
		return {
			model: s8Binding(record.model),
			thinking: typeof record.thinking === "string" ? record.thinking : undefined,
			agent: typeof record.agent === "string" ? record.agent : undefined,
		};
	}

	function s8NormalizeDefaults(raw: unknown): DefaultsState {
		const record = asRecord(raw) ?? {};
		const originRaw = asRecord(record.defaultsOrigin) ?? asRecord(record.origins) ?? {};
		const can = asRecord(record.can);
		const agents: DefaultsState["agents"] = [];
		if (Array.isArray(record.agents)) {
			for (const item of record.agents) {
				const agent = asRecord(item);
				if (agent === null) continue;
				const name = s8Text(agent.name).trim();
				if (name === "") continue;
				agents.push({
					name,
					description:
						typeof agent.description === "string" ? agent.description : undefined,
					source: typeof agent.source === "string" ? agent.source : undefined,
					layer: typeof agent.layer === "string" ? agent.layer : undefined,
				});
			}
		}
		const skills: DefaultsState["skills"] = [];
		if (Array.isArray(record.skills)) {
			for (const item of record.skills) {
				const skill = asRecord(item);
				if (skill === null) continue;
				const name = s8Text(skill.name).trim();
				if (name === "") continue;
				skills.push({ name, description: s8Text(skill.description) });
			}
		}
		return {
			workspaceDefaults: s8Scope(record.workspaceDefaults),
			installDefaults: s8Scope(record.installDefaults),
			defaultModel: s8Binding(record.defaultModel),
			defaultThinking: s8Text(record.defaultThinking),
			defaultAgent: s8Text(record.defaultAgent),
			origins: {
				model: typeof originRaw.model === "string" ? originRaw.model : undefined,
				thinking: typeof originRaw.thinking === "string" ? originRaw.thinking : undefined,
				agent: typeof originRaw.agent === "string" ? originRaw.agent : undefined,
			},
			defaults: Array.isArray(record.defaults)
				? (clone(record.defaults) as DefaultsState["defaults"])
				: [],
			agents,
			skills,
			admin: s8Bool(record.admin),
			role: typeof record.role === "string" ? record.role : undefined,
			canMakeRoom: can !== null ? s8Bool(can.makeRoom) : s8Bool(record.canMakeRoom),
		};
	}

	const s8Defaults: DefaultsState = s8NormalizeDefaults(s8Config.defaultsState);

	function s8WorkspacePath(name: string): string {
		const base = s8WorkspacesDir !== "" ? s8WorkspacesDir : "/home/marcelo/acornd/workspaces";
		return `${base}/${name}`;
	}

	function s8Listing(): WorkspacesListing {
		return clone({
			workspacesDir: s8WorkspacesDir,
			workspaces: s8Workspaces,
			engines: s8Engines,
		});
	}

	function s8RebuildSecrets(): void {
		const global = clone(s8Secrets.global)
			.map((secret): SecretMeta => ({
				...secret,
				overrides: false,
				overridden: false,
				source: undefined,
			}))
			.sort((left, right) => left.name.localeCompare(right.name));
		const own = clone(s8Secrets.own)
			.map((secret): SecretMeta => ({
				...secret,
				overrides: false,
				overridden: false,
				source: undefined,
			}))
			.sort((left, right) => left.name.localeCompare(right.name));
		const ownNames = new Set(own.map((secret) => secret.name));
		const globalNames = new Set(global.map((secret) => secret.name));
		for (const secret of global) secret.overridden = ownNames.has(secret.name);
		for (const secret of own) secret.overrides = globalNames.has(secret.name);
		const effective: SecretMeta[] = [];
		for (const secret of global) {
			if (secret.overridden === true) continue;
			effective.push({ ...secret, source: "global" });
		}
		for (const secret of own) effective.push({ ...secret, source: "workspace" });
		s8Secrets = { ...s8Secrets, global, own, effective };
	}

	function s8SecretsAnswer(): SecretsAnswer {
		return clone(s8Secrets);
	}

	function s8PeopleAnswer(): PeopleAnswer {
		return clone({ people: s8People });
	}

	function s8LinkAnswer(kind: "invite" | "reset", expires: string): PersonLinkAnswer {
		const token = kind === "invite" ? "ABCDEFGH23456789" : "JKMNPRSTUVWXYZ23";
		const code = `${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}-${token.slice(12, 16)}`;
		return clone({
			...s8PeopleAnswer(),
			url: `/${kind}#${token}`,
			code,
			expires,
		});
	}

	function s8StatusAnswer(): UpdateStatus {
		return clone(s8UpdateStatus);
	}

	function s8NowIso(): string {
		return new Date().toISOString();
	}

	function s8Today(): string {
		return new Date().toISOString().slice(0, 10);
	}

	async function s8Prepare(method: string): Promise<FakeMethodOverride | undefined> {
		const snake = method.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
		const override = await prepareMethod([method, snake]);
		const delay = s8DelayMs[method] ?? s8DelayMs[snake] ?? 0;
		if (delay > 0) {
			await new Promise<void>((resolve) => {
				window.setTimeout(resolve, delay);
			});
		}
		const error = s8Errors[method] ?? s8Errors[snake];
		if (error !== undefined) throw new Error(error);
		return override;
	}

	function s8Slug(title: string): string {
		const base =
			title
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "") || "workspace";
		let name = base;
		let index = 2;
		while (s8Workspaces.some((workspace) => workspace.name === name)) {
			name = `${base}-${index}`;
			index += 1;
		}
		return name;
	}

	function s8FindPerson(email: string): Person | undefined {
		const wanted = email.trim().toLowerCase();
		return s8People.find((person) => person.email.toLowerCase() === wanted);
	}

	function notifyOnboardingHandlers(): void {
		for (const handler of [...onboardingHandlers]) handler();
	}

	function emitOnboardingFinished(): void {
		notifyOnboardingHandlers();
		if (config.kind === "tauri") {
			try {
				window.localStorage.setItem(ONBOARDING_EVENT_KEY, `${Date.now()}:${Math.random()}`);
			} catch {
				// Storage can be blocked; same-window handlers still run.
			}
		}
	}

	function parseStore(raw: string | null): GatewayStore | null {
		if (raw === null) return null;
		try {
			const parsed = JSON.parse(raw) as GatewayStore;
			if (!Array.isArray(parsed.gateways) || typeof parsed.activeId !== "string") {
				return null;
			}
			if (parsed.gateways.length === 0) {
				return { gateways: [], activeId: "" };
			}
			if (!parsed.gateways.some((gateway) => gateway.id === parsed.activeId)) {
				return null;
			}
			return parsed;
		} catch {
			return null;
		}
	}

	function readPersisted(): GatewayStore | null {
		try {
			return parseStore(window.localStorage.getItem(STORAGE_KEY));
		} catch {
			return null;
		}
	}

	const seedStore: GatewayStore = {
		gateways: config.gateways,
		activeId: config.activeId,
	};
	const persisted = readPersisted();
	let store: GatewayStore;
	if (config.kind === "preview") {
		store = persisted !== null && persisted.gateways.length > 0 ? persisted : clone(seedStore);
	} else if (persisted !== null && persisted.gateways.length > 0) {
		store = persisted;
	} else if (config.gateways.length > 0) {
		store = clone(seedStore);
	} else if (config.savedGateway !== null) {
		const saved = config.savedGateway;
		store = {
			activeId: saved.id,
			gateways: [
				{
					id: saved.id,
					name: saved.name,
					address: saved.address,
					state: "connected",
					...(saved.email === "" ? {} : { email: saved.email }),
				},
			],
		};
	} else {
		store = { gateways: [], activeId: "" };
	}

	function persist(): void {
		try {
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
		} catch {
			// Storage can be blocked; in-memory state still drives this page.
		}
	}

	function notify(): void {
		for (const listener of [...listeners]) listener();
	}

	function mutate(mutator: (draft: GatewayStore) => void): void {
		mutator(store);
		persist();
		notify();
	}

	function infoFromGateway(gateway: Gateway | undefined): GatewayInfo | null {
		if (gateway === undefined) return null;
		return {
			id: gateway.id,
			name: gateway.name,
			address: gateway.address,
			email: gateway.email ?? "",
			setup: false,
		};
	}

	function emitGatewayChangedFromStore(): void {
		const active = store.gateways.find((gateway) => gateway.id === store.activeId);
		const info = infoFromGateway(active);
		for (const handler of [...gatewayChangedHandlers]) handler(info);
	}

	function applyTauriStore(next: GatewayStore, persistStore = true): void {
		store = next;
		if (persistStore) persist();
		notify();
		emitGatewayChangedFromStore();
	}

	function outcomeFor(gateway: Gateway, fallback: "connected" | "saved"): GatewayState {
		const configured = config.outcomes[gateway.id];
		if (configured !== undefined) return configured;
		if (gateway.address.includes("unreachable") || gateway.id === "studio") {
			return "offline";
		}
		return fallback;
	}

	function checkOutcomeFor(gateway: Gateway, activeId: string): GatewayState {
		const configured = config.outcomes[gateway.id];
		if (configured === "offline" || configured === "unauthorized" || configured === "saved") {
			return configured;
		}
		if (gateway.address.includes("unreachable") || gateway.id === "studio") {
			return "offline";
		}
		return gateway.id === activeId ? "connected" : "saved";
	}

	function restoreOutcomeFor(gateway: Gateway): GatewayState {
		const configured = config.outcomes[gateway.id];
		if (configured === "offline" || configured === "unauthorized") return configured;
		if (gateway.address.includes("unreachable") || gateway.id === "studio") {
			return "offline";
		}
		if (gateway.state === "offline" || gateway.state === "unauthorized") {
			return gateway.state;
		}
		return "connected";
	}

	function nameFromAddress(address: string): string {
		try {
			const url = new URL(address.includes("://") ? address : `http://${address}`);
			const host = url.hostname;
			if (host === "") return "gateway";
			if (/^\d/.test(host)) return host;
			return host.split(".")[0] || host;
		} catch {
			return "gateway";
		}
	}

	function uniqueId(name: string): string {
		const base =
			name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "") || "gateway";
		let id = base;
		let index = 2;
		while (store.gateways.some((gateway) => gateway.id === id)) {
			id = `${base}-${index}`;
			index += 1;
		}
		return id;
	}

	function switchLocal(id: string): void {
		const target = store.gateways.find((gateway) => gateway.id === id);
		if (target === undefined) return;
		if (store.activeId === id && target.state === "connected") return;
		mutate((draft) => {
			for (const gateway of draft.gateways) {
				if (gateway.state === "connected" || gateway.state === "connecting") {
					gateway.state = "saved";
				}
			}
			draft.activeId = id;
			const next = draft.gateways.find((gateway) => gateway.id === id);
			if (next !== undefined) next.state = "connecting";
		});
		window.setTimeout(() => {
			if (store.activeId !== id) return;
			const gateway = store.gateways.find((entry) => entry.id === id);
			if (gateway === undefined) return;
			const state =
				config.outcomes[id] ??
				(gateway.address.includes("unreachable") || id === "studio"
					? "offline"
					: "connected");
			mutate((draft) => {
				const entry = draft.gateways.find((item) => item.id === id);
				if (entry === undefined) return;
				entry.state = state;
				if (state === "connected") entry.email = entry.email ?? config.email;
			});
		}, config.switchDelayMs);
	}

	const workspaceData: Record<string, unknown> = clone(config.workspaceStates);
	const gatewayWorkspaceData: Record<string, Record<string, unknown>> = clone(
		config.gatewayWorkspaceStates,
	);
	const createdConversationCounters = new Map<string, number>();
	const draftByConversation = new Map<string, unknown>();
	const runTimers = new Map<string, number[]>();
	const streamSubscriptionCounts = new Map<string, number>();
	let uploadCounter = 0;
	let activeGatewayStream: {
		workspace: string;
		conversation: string;
		token: number;
		handler: (event: GatewayEvent) => void;
	} | null = null;

	function workspaceStatesForActive(): Record<string, unknown> {
		return gatewayWorkspaceData[store.activeId] ?? workspaceData;
	}

	function entriesMapForActive(): Record<string, unknown[]> {
		return config.gatewayEntries[store.activeId] ?? config.entries;
	}

	function entriesKey(workspace: string, conversation: string): string {
		return `${workspace}/${conversation}`;
	}

	function entriesFor(workspace: string, conversation: string): unknown[] {
		const key = entriesKey(workspace, conversation);
		const map = entriesMapForActive();
		const raw = map[key] ?? map[conversation] ?? [];
		return clone(raw).sort((left, right) => {
			const leftId =
				typeof left === "object" && left !== null
					? Number((left as { id?: unknown }).id)
					: Number.NaN;
			const rightId =
				typeof right === "object" && right !== null
					? Number((right as { id?: unknown }).id)
					: Number.NaN;
			if (Number.isFinite(leftId) && Number.isFinite(rightId)) return leftId - rightId;
			return 0;
		});
	}

	function entryId(entry: unknown): string | undefined {
		if (typeof entry !== "object" || entry === null) return undefined;
		const id = (entry as { id?: unknown }).id;
		if (typeof id === "number" || typeof id === "string") return String(id);
		return undefined;
	}

	function conversationFromState(workspace: string, conversation: string): unknown {
		const state = workspaceStateRecord(workspace);
		if (typeof state === "object" && state !== null) {
			const conversations = (state as { conversations?: unknown }).conversations;
			if (Array.isArray(conversations)) {
				const found = conversations.find(
					(item) =>
						typeof item === "object" &&
						item !== null &&
						String((item as { id?: unknown }).id) === conversation,
				);
				if (found !== undefined) return clone(found);
			}
		}
		return { id: conversation, title: `Conversation ${conversation}` };
	}

	function loadEntriesPage(
		workspace: string,
		conversation: string,
		before: string | undefined,
		limit: number,
	): EntryPage {
		const all = entriesFor(workspace, conversation);
		const cursor = before === undefined ? undefined : Number(before);
		const pool =
			cursor === undefined || !Number.isFinite(cursor)
				? all
				: all.filter((entry) => {
						const id = Number(entryId(entry));
						return Number.isFinite(id) && id < cursor;
					});
		const size = limit > 0 ? limit : 50;
		const page = pool.slice(-size);
		const hasMore = pool.length > page.length;
		const oldest = page[0];
		if (hasMore && oldest !== undefined) {
			const next = entryId(oldest);
			if (next !== undefined) return { entries: clone(page), hasMore, next };
		}
		return { entries: clone(page), hasMore: false };
	}

	function fallbackWorkspaceList(): unknown {
		const byName = new Map<string, unknown>();
		const add = (value: unknown) => {
			if (typeof value !== "object" || value === null) return;
			const name = (value as { name?: unknown }).name;
			if (typeof name !== "string" || name === "" || byName.has(name)) return;
			byName.set(name, value);
		};
		const states = workspaceStatesForActive();
		for (const key of Object.keys(states)) {
			const state = states[key];
			if (typeof state !== "object" || state === null) continue;
			const record = state as { workspaces?: unknown; workspace?: unknown };
			if (Array.isArray(record.workspaces)) {
				for (const item of record.workspaces) add(item);
			}
			if (record.workspace !== undefined) add(record.workspace);
		}
		const providerState = config.providerState !== null ? asRecord(providerStateData) : null;
		if (providerState !== null) {
			if (Array.isArray(providerState.workspaces)) {
				for (const item of providerState.workspaces) add(item);
			}
			if (providerState.workspace !== undefined) add(providerState.workspace);
		}
		return { workspacesDir: "", workspaces: [...byName.values()] };
	}

	const statusIndexes = new Map<string, number>();
	let activeStreamToken = 0;
	const PROVIDER_STORAGE_KEY = "acornd.test.providers.v1";
	let providerCatalogData: unknown = clone(config.providerCatalog);
	let providerStateData: unknown = clone(config.providerState);
	const providerAllowlistData: Record<string, string[]> = clone(config.providerAllowlist);
	try {
		const raw = window.localStorage.getItem(PROVIDER_STORAGE_KEY);
		if (raw !== null) {
			const parsed = JSON.parse(raw) as {
				catalog?: unknown;
				state?: unknown;
				allowlist?: Record<string, string[]>;
			};
			if (parsed.catalog !== undefined) providerCatalogData = clone(parsed.catalog);
			if (parsed.state !== undefined) providerStateData = clone(parsed.state);
			if (parsed.allowlist !== undefined) {
				for (const key of Object.keys(providerAllowlistData))
					delete providerAllowlistData[key];
				for (const [key, value] of Object.entries(parsed.allowlist)) {
					if (Array.isArray(value)) providerAllowlistData[key] = clone(value);
				}
			}
		}
	} catch {
		// Ignore corrupt persisted provider fixtures.
	}

	function persistProviderData(): void {
		try {
			window.localStorage.setItem(
				PROVIDER_STORAGE_KEY,
				JSON.stringify({
					catalog: providerCatalogData,
					state: providerStateData,
					allowlist: providerAllowlistData,
				}),
			);
		} catch {
			// Storage can be blocked; in-memory provider fixtures still drive this page.
		}
	}

	function refreshProviderDataFromStorage(): void {
		try {
			const raw = window.localStorage.getItem(PROVIDER_STORAGE_KEY);
			if (raw === null) return;
			const parsed = JSON.parse(raw) as {
				catalog?: unknown;
				state?: unknown;
				allowlist?: Record<string, string[]>;
			};
			if (parsed.catalog !== undefined) providerCatalogData = clone(parsed.catalog);
			if (parsed.state !== undefined) providerStateData = clone(parsed.state);
			if (parsed.allowlist !== undefined) {
				for (const key of Object.keys(providerAllowlistData))
					delete providerAllowlistData[key];
				for (const [key, value] of Object.entries(parsed.allowlist)) {
					if (Array.isArray(value)) providerAllowlistData[key] = clone(value);
				}
			}
			syncWorkspaceProviders();
		} catch {
			// Ignore corrupt persisted provider fixtures.
		}
	}
	let providerAuthHandler: ((payload: ProviderAuthPayload) => void) | null = null;
	let providerAuthCounter = 0;
	let providerAuthGeneration = 0;
	const providerAuthTimers: number[] = [];

	function asRecord(value: unknown): Record<string, unknown> | null {
		return typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: null;
	}

	function workspaceStateRegistry(): Record<string, unknown>[] {
		const records: Record<string, unknown>[] = [];
		const add = (value: unknown): void => {
			const record = asRecord(value);
			if (record !== null && !records.includes(record)) records.push(record);
		};
		add(providerStateData);
		for (const item of Object.values(workspaceData)) add(item);
		for (const group of Object.values(gatewayWorkspaceData)) {
			for (const item of Object.values(group)) add(item);
		}
		return records;
	}

	function workspaceStateRecord(workspace: string): Record<string, unknown> | null {
		if (config.providerState !== null) {
			const record = asRecord(providerStateData);
			if (record !== null) return record;
		}
		return asRecord(workspaceStatesForActive()[workspace]);
	}

	function syncWorkspaceProviders(): void {
		if (config.providerCatalog === null) return;
		const providers = catalogEntries().map((entry) => {
			const id = String(entry.id ?? "");
			const allowed = new Set(
				Array.isArray(providerAllowlistData[id]) ? providerAllowlistData[id] : [],
			);
			const models = Array.isArray(entry.models)
				? entry.models.filter((model) => {
						const record = asRecord(model);
						return record !== null && allowed.has(String(record.id));
					})
				: [];
			return { ...entry, models };
		});
		for (const state of workspaceStateRegistry()) {
			state.providers = clone(providers);
		}
	}

	function catalogEntries(): Record<string, unknown>[] {
		if (Array.isArray(providerCatalogData)) {
			return providerCatalogData.filter(
				(item): item is Record<string, unknown> => asRecord(item) !== null,
			);
		}
		const record = asRecord(providerCatalogData);
		if (record !== null && Array.isArray(record.providers)) {
			return record.providers.filter(
				(item): item is Record<string, unknown> => asRecord(item) !== null,
			);
		}
		return [];
	}

	function updateCatalogProvider(
		providerId: string,
		mutate: (entry: Record<string, unknown>) => void,
	): void {
		const entries = catalogEntries().map((entry) => {
			if (String(entry.id) !== providerId) return entry;
			const copy = { ...entry };
			mutate(copy);
			return copy;
		});
		const record = asRecord(providerCatalogData);
		if (record !== null && Array.isArray(record.providers)) {
			record.providers = entries;
		} else {
			providerCatalogData = { providers: entries };
		}
	}

	function providerStateRecord(): Record<string, unknown> {
		const record = asRecord(providerStateData);
		if (record !== null) return record;
		providerStateData = {
			providers: [],
			installDefaults: {},
			workspaceDefaults: {},
			defaultThinking: "",
			defaultAgent: "",
			agents: [],
		};
		return providerStateData as Record<string, unknown>;
	}

	function updateStateProvider(
		providerId: string,
		mutate: (entry: Record<string, unknown>) => void,
	): void {
		const state = providerStateRecord();
		if (!Array.isArray(state.providers)) return;
		state.providers = state.providers.map((item) => {
			const entry = asRecord(item);
			if (entry === null || String(entry.id) !== providerId) return item;
			const copy = { ...entry };
			mutate(copy);
			return copy;
		});
	}

	function setProviderAuthenticated(
		providerId: string,
		authType: ProviderAuthType | undefined,
		authenticated: boolean,
	): void {
		updateCatalogProvider(providerId, (entry) => {
			entry.authenticated = authenticated;
			if (authenticated) {
				if (authType !== undefined) entry.authType = authType;
				entry.source = "login";
			} else {
				delete entry.authType;
				delete entry.source;
			}
		});
		updateStateProvider(providerId, (entry) => {
			entry.authenticated = authenticated;
			if (authenticated) {
				if (authType !== undefined) entry.authType = authType;
			} else {
				delete entry.authType;
			}
		});
		syncWorkspaceProviders();
		persistProviderData();
	}

	function clearProviderAuthTimers(): void {
		for (const handle of providerAuthTimers.splice(0)) window.clearTimeout(handle);
	}

	function providerError(key: string): void {
		const message = config.providerErrors[key];
		if (message !== undefined) throw new Error(message);
	}

	function installDefaultsRecord(): Record<string, unknown> {
		const state = providerStateRecord();
		const defaults = asRecord(state.installDefaults);
		if (defaults !== null) return defaults;
		const next: Record<string, unknown> = {};
		state.installDefaults = next;
		return next;
	}

	function updateWorkspaceDefaultModel(provider: string, modelId: string): void {
		const state = providerStateRecord();
		installDefaultsRecord().model = { provider, modelId };
		const resolved = asRecord(state.defaultModel);
		if (resolved !== null) {
			resolved.provider = provider;
			resolved.modelId = modelId;
		} else {
			state.defaultModel = { provider, modelId };
		}
		for (const entry of workspaceStateRegistry()) {
			if (entry === state) continue;
			const defaults = asRecord(entry.installDefaults);
			if (defaults !== null) {
				defaults.model = { provider, modelId };
			} else if (entry.installDefaults === undefined) {
				entry.installDefaults = { model: { provider, modelId } };
			}
			const binding = asRecord(entry.defaultModel);
			if (binding !== null) {
				binding.provider = provider;
				binding.modelId = modelId;
			} else {
				entry.defaultModel = { provider, modelId };
			}
		}
	}

	function updateWorkspaceDefaultField(field: "thinking" | "agent", value: string): void {
		const state = providerStateRecord();
		installDefaultsRecord()[field] = value;
		state[field === "thinking" ? "defaultThinking" : "defaultAgent"] = value;
		for (const entry of workspaceStateRegistry()) {
			if (entry === state) continue;
			const defaults = asRecord(entry.installDefaults);
			if (defaults !== null) {
				defaults[field] = value;
			} else if (entry.installDefaults === undefined) {
				entry.installDefaults = { [field]: value };
			}
			entry[field === "thinking" ? "defaultThinking" : "defaultAgent"] = value;
		}
	}

	function conversationRunKey(workspace: string, conversation: string): string {
		return `${workspace}/${conversation}`;
	}

	function mutableWorkspaceState(workspace: string): Record<string, unknown> | null {
		return workspaceStateRecord(workspace);
	}

	function conversationActionError(action: string, conversation?: string): string | undefined {
		if (conversation !== undefined) {
			const scoped = config.conversationErrors[`${action}:${conversation}`];
			if (scoped !== undefined) return scoped;
		}
		return config.conversationErrors[action];
	}

	function rememberStateDraft(workspace: string, state: Record<string, unknown>): void {
		const active = asRecord(state.conversation);
		const conversationId = active === null ? "" : String(active.id ?? "");
		if (conversationId === "" || asRecord(state.draft) === null) return;
		draftByConversation.set(entriesKey(workspace, conversationId), clone(state.draft));
	}

	function storeConversationDraft(
		workspace: string,
		state: Record<string, unknown>,
		conversationId: string,
		draft: unknown,
	): void {
		const key = entriesKey(workspace, conversationId);
		if (draft === undefined || draft === null) {
			draftByConversation.delete(key);
		} else {
			draftByConversation.set(key, clone(draft));
		}
		const active = asRecord(state.conversation);
		if (active !== null && String(active.id ?? "") === conversationId) {
			if (draft === undefined || draft === null) delete state.draft;
			else state.draft = clone(draft);
		}
	}

	function syncActiveConversation(
		workspace: string,
		state: Record<string, unknown>,
		record: Record<string, unknown>,
	): void {
		const previous = asRecord(state.conversation);
		const previousId = previous === null ? "" : String(previous.id ?? "");
		const nextId = String(record.id ?? "");
		state.conversation = clone(record);
		if (previousId === nextId) return;
		const key = entriesKey(workspace, nextId);
		const stored = draftByConversation.get(key);
		if (stored === undefined) delete state.draft;
		else state.draft = clone(stored);
	}

	function findConversationRecord(
		state: Record<string, unknown>,
		conversationId: string,
	): Record<string, unknown> | null {
		if (Array.isArray(state.conversations)) {
			const found = state.conversations.find((item) => {
				const entry = asRecord(item);
				return entry !== null && String(entry.id) === conversationId;
			});
			const record = asRecord(found);
			if (record !== null) return record;
		}
		const active = asRecord(state.conversation);
		if (active !== null && String(active.id) === conversationId) return active;
		return null;
	}

	function updateConversationRecord(
		state: Record<string, unknown>,
		conversationId: string,
		mutate: (record: Record<string, unknown>) => void,
	): Record<string, unknown> | null {
		let updated: Record<string, unknown> | null = null;
		const apply = (item: unknown): unknown => {
			const entry = asRecord(item);
			if (entry === null || String(entry.id) !== conversationId) return item;
			const next = { ...entry };
			mutate(next);
			updated = next;
			return next;
		};
		if (Array.isArray(state.conversations)) {
			state.conversations = state.conversations.map(apply);
		}
		const active = asRecord(state.conversation);
		if (active !== null && String(active.id) === conversationId) {
			const next = { ...active };
			mutate(next);
			state.conversation = next;
			updated = next;
		}
		return updated;
	}

	function createConversationRecord(
		workspace: string,
		state: Record<string, unknown>,
	): Record<string, unknown> {
		const conversations = Array.isArray(state.conversations) ? state.conversations : [];
		let counter = createdConversationCounters.get(workspace) ?? 0;
		let id = "";
		do {
			counter += 1;
			id = `conv-${counter}`;
		} while (
			conversations.some((item) => {
				const entry = asRecord(item);
				return entry !== null && String(entry.id) === id;
			})
		);
		createdConversationCounters.set(workspace, counter);
		const created = {
			id,
			title: "New session",
			root: true,
			hidden: false,
			running: false,
			lastEntryId: "0",
			updatedAt: Date.now(),
			tokens: 0,
			cost: 0,
		};
		state.conversations = [created, ...conversations];
		return created;
	}

	function applyAgentChange(
		state: Record<string, unknown>,
		change: {
			provider?: unknown;
			modelId?: unknown;
			thinkingLevel?: unknown;
			definition?: unknown;
		},
	): void {
		const agent = { ...(asRecord(state.agent) ?? {}) };
		const inherited = { ...(asRecord(state.inherited) ?? {}) };
		const defaultModel = asRecord(state.defaultModel) ?? {};
		const defaultThinking =
			typeof state.defaultThinking === "string" ? state.defaultThinking : "";
		const defaultAgent = typeof state.defaultAgent === "string" ? state.defaultAgent : "";
		const provider = typeof change.provider === "string" ? change.provider : null;
		const modelId = typeof change.modelId === "string" ? change.modelId : null;
		const thinkingLevel =
			typeof change.thinkingLevel === "string" ? change.thinkingLevel : null;
		const definition = typeof change.definition === "string" ? change.definition : null;
		if (provider !== null || modelId !== null) {
			const nextProvider = provider ?? String(agent.provider ?? "");
			const nextModel = modelId ?? String(agent.modelId ?? "");
			if (nextProvider === "" || nextModel === "") {
				agent.provider = String(defaultModel.provider ?? "");
				agent.modelId = String(defaultModel.modelId ?? "");
				inherited.model = true;
			} else {
				agent.provider = nextProvider;
				agent.modelId = nextModel;
				inherited.model = false;
			}
		}
		if (thinkingLevel !== null) {
			if (thinkingLevel === "") {
				agent.thinkingLevel = defaultThinking;
				inherited.thinking = true;
			} else {
				agent.thinkingLevel = thinkingLevel;
				inherited.thinking = false;
			}
		}
		if (definition !== null) {
			if (definition === "") {
				agent.definition = defaultAgent || "general";
				inherited.agent = true;
			} else {
				agent.definition = definition;
				inherited.agent = false;
			}
		}
		state.agent = agent;
		state.inherited = inherited;
	}

	function patchConversationInState(
		workspace: string,
		conversationId: string,
		patch: NonNullable<FakeConversationEvent["statePatch"]>,
	): void {
		const state = mutableWorkspaceState(workspace);
		if (state === null) return;
		const apply = (item: unknown): unknown => {
			const entry = asRecord(item);
			if (entry === null || String(entry.id) !== conversationId) return item;
			return { ...entry, ...patch };
		};
		if (Array.isArray(state.conversations)) {
			state.conversations = state.conversations.map(apply);
		}
		if (asRecord(state.conversation) !== null) {
			state.conversation = apply(state.conversation);
		}
	}

	function emitGatewayStreamEvent(
		workspace: string,
		conversation: string,
		kind: "state" | "frame",
		data: unknown,
	): void {
		const stream = activeGatewayStream;
		if (
			stream === null ||
			stream.workspace !== workspace ||
			stream.conversation !== conversation
		) {
			return;
		}
		stream.handler({ kind, workspace, conversation, data: clone(data) });
	}

	function emitWorkspaceState(workspace: string): void {
		const stream = activeGatewayStream;
		if (stream === null || stream.workspace !== workspace) return;
		const state = workspaceStatesForActive()[workspace];
		if (state === undefined) return;
		stream.handler({
			kind: "state",
			workspace,
			conversation: stream.conversation,
			data: clone(state),
		});
	}

	function clearRunTimers(workspace: string, conversation: string): void {
		const key = conversationRunKey(workspace, conversation);
		const handles = runTimers.get(key);
		if (handles === undefined) return;
		for (const handle of handles) window.clearTimeout(handle);
		runTimers.delete(key);
	}

	let scheduledFrameSeq = 0;
	function scheduleConversationEvents(
		workspace: string,
		conversation: string,
		events: FakeConversationEvent[],
	): void {
		const key = conversationRunKey(workspace, conversation);
		const handles = runTimers.get(key) ?? [];
		for (const [eventIndex, event] of events.entries()) {
			const handle = window.setTimeout(() => {
				const current = runTimers.get(key);
				if (current !== undefined) {
					const index = current.indexOf(handle);
					if (index >= 0) current.splice(index, 1);
				}
				void passGate(`conversation_event:${workspace}/${conversation}:${eventIndex}`).then(
					() => {
						if (runTimers.get(key) !== handles) return;
						if (event.statePatch !== undefined) {
							patchConversationInState(workspace, conversation, event.statePatch);
						}
						if (event.kind === "state") {
							const data =
								event.data !== undefined
									? event.data
									: clone(workspaceStatesForActive()[workspace]);
							emitGatewayStreamEvent(workspace, conversation, "state", data);
							return;
						}
						const data =
							event.data !== undefined
								? event.data
								: {
										type: "view",
										conversationId: conversation,
										seq: ++scheduledFrameSeq,
										pages: true,
										value: event.value ?? { entries: [], docs: {} },
										...(event.acornd === undefined
											? {}
											: { acornd: clone(event.acornd) }),
									};
						emitGatewayStreamEvent(workspace, conversation, "frame", data);
					},
				);
			}, event.delayMs ?? 0);
			handles.push(handle);
		}
		runTimers.set(key, handles);
	}

	syncWorkspaceProviders();

	function completeClaim(address: string, code: string, email: string): GatewayInfo {
		const value = address.trim();
		if (value === "") throw new Error(config.connectErrors.addressRequired);
		if (value.includes("unreachable")) {
			throw new Error(config.claimErrors.unreachable);
		}
		if (sessionClaimed) {
			throw new Error(config.claimErrors.alreadyClaimed);
		}
		const normalizeToken = (value: string): string =>
			value
				.trim()
				.toUpperCase()
				.replace(/[-#\s]/g, "");
		if (normalizeToken(code) !== normalizeToken(setupCode)) {
			throw new Error(config.claimErrors.wrongCode);
		}
		const adminEmail = email.trim();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
			const custom = config.claimErrors.badEmail;
			throw new Error(custom !== "" ? custom : `"${adminEmail}" is not an email address`);
		}
		const existing = store.gateways.find((gateway) => gateway.address === value);
		const gatewayName = existing?.name ?? nameFromAddress(value);
		const id = existing?.id ?? uniqueId(gatewayName);
		const gateway: Gateway = {
			id,
			name: gatewayName,
			address: value,
			state: "connected",
			email: adminEmail,
		};
		const gateways: Gateway[] = store.gateways.some((item) => item.id === id)
			? store.gateways.map((item) => (item.id === id ? gateway : item))
			: [...store.gateways, gateway];
		if (config.kind === "tauri") {
			applyTauriStore({ gateways, activeId: id }, true);
		} else {
			store = { gateways, activeId: id };
			persist();
			notify();
			emitGatewayChangedFromStore();
		}
		sessionClaimed = true;
		sessionSetup = false;
		sessionEmail = adminEmail;
		sessionSignedIn = true;
		sessionVerified = true;
		return {
			id,
			name: gatewayName,
			address: value,
			email: adminEmail,
			setup: false,
		};
	}

	const bridge: AppBridge = {
		kind: config.kind,
		async initialize(): Promise<void> {
			if (config.kind !== "tauri") return;
			record("gateways_state");
			record("restore_gateway");
			const active =
				store.gateways.find((gateway) => gateway.id === store.activeId) ??
				(store.activeId === "" ? store.gateways[0] : undefined);
			if (active !== undefined) {
				const state = restoreOutcomeFor(active);
				const gateways = store.gateways.map((gateway) =>
					gateway.id === active.id
						? {
								...gateway,
								state,
								...(state === "connected"
									? { email: gateway.email ?? config.email }
									: {}),
							}
						: gateway,
				);
				applyTauriStore({ gateways, activeId: active.id }, true);
			} else {
				applyTauriStore(
					{ gateways: store.gateways, activeId: store.activeId },
					store.gateways.length > 0,
				);
			}
		},
		async snapshot(): Promise<ShellSnapshot> {
			record("snapshot");
			const view = config.snapshots[store.activeId] ?? config.snapshot.view;
			return { version: config.snapshot.version, view: clone(view) };
		},
		async capabilities(): Promise<HostCapabilities> {
			record("capabilities");
			return clone(capabilities);
		},
		async inputCapabilities(): Promise<InputCapabilities> {
			record("inputCapabilities");
			return clone(input);
		},
		onInputCapabilitiesChange(handler: (input: InputCapabilities) => void): () => void {
			inputHandlers.add(handler);
			return () => {
				inputHandlers.delete(handler);
			};
		},
		layoutMode(): LayoutMode {
			return layout;
		},
		onLayoutChange(handler: (mode: LayoutMode) => void): () => void {
			layoutHandlers.add(handler);
			return () => {
				layoutHandlers.delete(handler);
			};
		},
		async onLifecycle(handler: (event: LifecycleEvent) => void): Promise<() => void> {
			lifecycleHandlers.add(handler);
			return () => {
				lifecycleHandlers.delete(handler);
			};
		},
		async onBack(handler: () => void): Promise<() => void> {
			backHandlers.add(handler);
			return () => {
				backHandlers.delete(handler);
			};
		},
		async notifyRunFinished(run: RunFinishedNotice): Promise<void> {
			record("notify_run_finished", clone(run));
		},
		async notifySecretNeeded(notice: SecretNeededNotice): Promise<void> {
			record("notify_secret_needed", clone(notice));
		},
		async openWindow(name: WindowName): Promise<void> {
			if (config.kind === "tauri") {
				record("open_window", { name });
				const params = new URLSearchParams(window.location.search);
				params.set("view", name);
				window.open(`${window.location.pathname}?${params.toString()}`, "_blank");
				return;
			}
			record("openWindow", name);
			if (config.kind === "web") {
				const path: Record<WindowName, string> = {
					settings: "/settings",
					workspaces: "/workspaces",
					runs: "/runs",
					gateways: "/gateways",
					onboarding: "/setup",
				};
				window.history.pushState({}, "", path[name]);
				window.dispatchEvent(new PopStateEvent("popstate"));
				return;
			}
			const params = new URLSearchParams(window.location.search);
			params.set("view", name);
			window.history.pushState({}, "", `${window.location.pathname}?${params.toString()}`);
			window.dispatchEvent(new PopStateEvent("popstate"));
		},
		async currentWindowLabel(): Promise<string | null> {
			record("currentWindowLabel");
			return null;
		},
		async onMenuEvent(handler: (name: string) => void): Promise<() => void> {
			record("onMenuEvent");
			menuHandlers.add(handler);
			return () => {
				menuHandlers.delete(handler);
			};
		},
		async onGatewayChanged(handler: (info: GatewayInfo | null) => void): Promise<() => void> {
			gatewayChangedHandlers.add(handler);
			return () => {
				gatewayChangedHandlers.delete(handler);
			};
		},
		async probeGateway(address: string): Promise<SessionInfo> {
			record("probe_gateway", { address });
			const value = address.trim();
			if (value === "") throw new Error(config.connectErrors.addressRequired);
			if (config.session.probeError !== undefined) {
				throw new Error(config.session.probeError);
			}
			if (value.includes("unreachable")) {
				throw new Error(config.connectErrors.unreachable);
			}
			return {
				setup: sessionSetup,
				email: sessionEmail,
				signedIn: sessionSignedIn,
				verified: sessionVerified,
			};
		},
		async passkeysAvailable(): Promise<boolean> {
			record("passkeys_available");
			return passkeysAvailable;
		},
		async desktopHandoffInfo(requestId: string): Promise<DesktopHandoffInfo> {
			record("desktop_handoff_info", { request_id: requestId });
			if (!sessionSignedIn) throw new Error("sign in to approve this desktop sign-in");
			if (handoffConfig.infoError !== undefined) throw new Error(handoffConfig.infoError);
			const id = requestId.trim();
			if (id === "") throw new Error("a desktop sign-in request is required");
			return {
				label: handoffConfig.label ?? "Desktop app",
				status: browserHandoffStatus,
				expiresAt: handoffConfig.expiresAt ?? "2026-12-23T12:05:00Z",
			};
		},
		async desktopHandoffDecision(
			requestId: string,
			decision: DesktopHandoffAction,
		): Promise<DesktopHandoffDecision> {
			record("desktop_handoff_decision", { request_id: requestId, decision });
			if (!sessionSignedIn) throw new Error("sign in to approve this desktop sign-in");
			requireRecent();
			if (handoffConfig.decisionError !== undefined) {
				throw new Error(handoffConfig.decisionError);
			}
			if (requestId.trim() === "") {
				throw new Error("a desktop sign-in request is required");
			}
			if (browserHandoffStatus !== "pending") {
				throw new Error(
					"this desktop sign-in expired or was cancelled: start again from the desktop app",
				);
			}
			browserHandoffStatus = decision === "approve" ? "approved" : "cancelled";
			return { status: browserHandoffStatus };
		},
		async claimGateway(
			address: string,
			code: string,
			email: string,
			name: string,
			password: string,
		): Promise<GatewayInfo> {
			record("claim_gateway", { address, code, email, name, password });
			return completeClaim(address, code, email);
		},
		async claimGatewayPasskey(
			address: string,
			code: string,
			email: string,
			name: string,
			options?: PasskeyCredentialOptions,
		): Promise<GatewayInfo> {
			record("claim_gateway_passkey", { address, code, email, name, ...(options ?? {}) });
			requireFakePasskeys();
			return completeClaim(address, code, email);
		},
		async signIn(secret: string): Promise<SessionInfo> {
			record("sign_in", { secret });
			failSession("signIn");
			return await acceptToken(secret);
		},
		async signInPassword(email: string, password: string): Promise<SessionInfo> {
			record("sign_in_password", { email, password });
			failSession("signInPassword");
			const address = email.trim();
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
				throw new Error(`"${address}" is not an email address`);
			}
			if (password.length < 12) {
				throw new Error("password must be at least 12 characters");
			}
			if (sessionPassword !== undefined && password !== sessionPassword) {
				throw new Error("that email address and password do not match");
			}
			sessionSetup = false;
			sessionSignedIn = true;
			sessionVerified = true;
			sessionEmail = address;
			return sessionDocument();
		},
		async signInPasskey(): Promise<SessionInfo> {
			record("sign_in_passkey");
			failSession("signInPasskey");
			requireFakePasskeys();
			sessionSetup = false;
			sessionSignedIn = true;
			sessionVerified = true;
			if (sessionEmail === "") sessionEmail = config.email;
			return sessionDocument();
		},
		async signInToken(secret: string): Promise<SessionInfo> {
			record("sign_in_token", { secret });
			failSession("signInToken");
			return await acceptToken(secret);
		},
		async verifySession(password: string): Promise<SessionInfo> {
			record("verify_session", { password });
			failSession("verifySession");
			if (password === "") throw new Error("a password is required");
			if (password.toLowerCase() === "wrong") {
				throw new Error("that password was not right");
			}
			sessionVerified = true;
			return sessionDocument();
		},
		async verifySessionPasskey(): Promise<SessionInfo> {
			record("verify_session_passkey");
			failSession("verifySessionPasskey");
			requireFakePasskeys();
			sessionVerified = true;
			return sessionDocument();
		},
		async listSessions(): Promise<SessionDevicesAnswer> {
			record("session_devices");
			const override = await prepareMethod(["listSessions", "listDevices", "devices"]);
			failSession("listSessions");
			if (override?.empty === true) return { devices: [] };
			return clone({ devices: sessionDevices });
		},
		async revokeSession(id: string): Promise<SessionDevicesAnswer> {
			record("revoke_session", { id });
			failSession("revokeSession");
			const target = sessionDevices.find((device) => device.id === id);
			if (target === undefined) throw new Error("no such session");
			sessionDevices = sessionDevices.filter((device) => device.id !== id);
			if (target.current) {
				sessionSignedIn = false;
				sessionVerified = false;
				sessionEmail = "";
			}
			return clone({ devices: sessionDevices });
		},
		async signOutAll(): Promise<SessionInfo> {
			record("sign_out_all");
			failSession("signOutAll");
			sessionDevices = [];
			sessionSignedIn = false;
			sessionVerified = false;
			sessionEmail = "";
			return sessionDocument();
		},
		async changePassword(password: string): Promise<SessionInfo> {
			record("change_password", { password });
			failSession("changePassword");
			requireRecent();
			if (password.length < 12) {
				throw new Error("password must be at least 12 characters");
			}
			if (password.toLowerCase() === "password1234") {
				throw new Error("choose a password that is not in the common-password list");
			}
			return sessionDocument();
		},
		async redeemLink(token: string, password: string): Promise<SessionInfo> {
			record("redeem_link", { token, password });
			failSession("redeemLink");
			if (config.session.linkError !== undefined) throw new Error(config.session.linkError);
			if (token.trim() === "") throw new Error("a link needs a token");
			if (password.length < 12) throw new Error("password must be at least 12 characters");
			sessionSetup = false;
			sessionSignedIn = true;
			sessionVerified = true;
			sessionEmail = config.session.linkEmail ?? sessionEmail;
			if (sessionEmail === "") sessionEmail = config.email;
			return {
				setup: false,
				email: sessionEmail,
				signedIn: true,
				verified: true,
			};
		},
		async redeemLinkPasskey(
			token: string,
			options?: PasskeyCredentialOptions,
		): Promise<SessionInfo> {
			record("redeem_link_passkey", { token, ...(options ?? {}) });
			failSession("redeemLinkPasskey");
			requireFakePasskeys();
			if (config.session.linkError !== undefined) throw new Error(config.session.linkError);
			if (token.trim() === "") throw new Error("a link needs a token");
			if (
				options?.password !== undefined &&
				options.password !== "" &&
				options.password.length < 12
			) {
				throw new Error("password must be at least 12 characters");
			}
			sessionSetup = false;
			sessionSignedIn = true;
			sessionVerified = true;
			sessionEmail = config.session.linkEmail ?? sessionEmail;
			if (sessionEmail === "") sessionEmail = config.email;
			return {
				setup: false,
				email: sessionEmail,
				signedIn: true,
				verified: true,
			};
		},
		async listPasskeys(): Promise<AccountPasskeysAnswer> {
			record("account_passkeys");
			const override = await prepareMethod(["listPasskeys", "passkeys"]);
			failSession("listPasskeys");
			requireFakePasskeys();
			if (override?.empty === true) return { passkeys: [] };
			return clone({ passkeys: fakePasskeys });
		},
		async addPasskey(passkeyName?: string): Promise<AccountPasskeysAnswer> {
			record("account_passkey_add", { passkey_name: passkeyName });
			failSession("addPasskey");
			requireRecent();
			requireFakePasskeys();
			const name = passkeyName?.trim() || "Passkey";
			let id = `pk-${fakePasskeys.length + 1}`;
			while (fakePasskeys.some((passkey) => passkey.id === id)) id = `${id}-new`;
			fakePasskeys = [
				...fakePasskeys,
				{
					id,
					name,
					created: new Date().toISOString(),
					rp_id: "coding.tailed76ef.ts.net",
				},
			];
			return clone({ passkeys: fakePasskeys });
		},
		async renamePasskey(id: string, name: string): Promise<AccountPasskeysAnswer> {
			record("account_passkey_rename", { id, name });
			failSession("renamePasskey");
			requireRecent();
			requireFakePasskeys();
			const trimmed = name.trim();
			if (trimmed === "") throw new Error("a passkey needs a name");
			if (!fakePasskeys.some((passkey) => passkey.id === id)) {
				throw new Error("that passkey is not on this account");
			}
			fakePasskeys = fakePasskeys.map((passkey) =>
				passkey.id === id ? { ...passkey, name: trimmed } : passkey,
			);
			return clone({ passkeys: fakePasskeys });
		},
		async removePasskey(id: string): Promise<AccountPasskeysAnswer> {
			record("account_passkey_remove", { id });
			failSession("removePasskey");
			requireRecent();
			requireFakePasskeys();
			if (!fakePasskeys.some((passkey) => passkey.id === id)) {
				throw new Error("that passkey is not on this account");
			}
			fakePasskeys = fakePasskeys.filter((passkey) => passkey.id !== id);
			return clone({ passkeys: fakePasskeys });
		},
		async signOut(): Promise<SessionInfo> {
			record("sign_out");
			failSession("signOut");
			sessionSignedIn = false;
			sessionVerified = false;
			sessionEmail = "";
			return {
				setup: sessionSetup,
				email: "",
				signedIn: false,
				verified: false,
			};
		},
		async onSessionLost(handler: () => void): Promise<() => void> {
			sessionLostHandlers.add(handler);
			return () => {
				sessionLostHandlers.delete(handler);
			};
		},
		async remoteStatus(): Promise<RemoteStatus> {
			record("remote_status");
			const override = await prepareMethod(["remoteStatus", "remote"]);
			if (config.remote.statusError !== undefined) {
				throw new Error(config.remote.statusError);
			}
			if (override?.empty === true) return { configured: false };
			return clone(remoteStatusData) as RemoteStatus;
		},
		async remotePreview(token: string): Promise<RemotePreview> {
			record("remote_preview", { token });
			if (config.remote.previewError !== undefined) {
				throw new Error(config.remote.previewError);
			}
			if (config.remote.preview !== undefined) {
				return clone(config.remote.preview) as RemotePreview;
			}
			return {
				zones: [{ name: "acornd.app", id: "zone-acornd", accountId: "account-acornd" }],
			};
		},
		async remoteApply(hostname: string, zone: string, token: string): Promise<RemoteStatus> {
			record("remote_apply", { hostname, zone, token });
			if (config.remote.applyError !== undefined) {
				throw new Error(config.remote.applyError);
			}
			if (config.remote.apply !== undefined) {
				const result = clone(config.remote.apply);
				const previous = asRecord(remoteStatusData);
				const next = asRecord(result);
				if (previous !== null && next !== null) {
					remoteStatusData = { ...previous, ...next };
				} else {
					remoteStatusData = result;
				}
				return clone(result) as RemoteStatus;
			}
			const previous = asRecord(remoteStatusData) ?? {};
			const applied = {
				...previous,
				configured: true,
				hostname,
				zoneId: zone,
				tunnel: "starting",
				restartRequired: true,
				steps: [
					{ name: "tunnel", created: true },
					{ name: "ingress", created: true },
					{ name: "dns", created: true },
				],
			};
			remoteStatusData = applied;
			return clone(applied) as RemoteStatus;
		},
		async remoteEnable(): Promise<RemoteEnableResult> {
			record("remote_enable");
			if (config.remote.enableError !== undefined) {
				throw new Error(config.remote.enableError);
			}
			const raw = config.remote.enable ?? { restarting: true };
			const recordValue = asRecord(raw) ?? {};
			const restarting = recordValue.restarting === true;
			const result = { ...recordValue, restarting };
			if (!restarting) {
				const previous = asRecord(remoteStatusData);
				if (previous !== null) {
					remoteStatusData = {
						...previous,
						restartRequired: false,
						tunnel: "connected",
					};
				}
			}
			return clone(result) as RemoteEnableResult;
		},
		async remoteCheck(): Promise<DoorReport> {
			record("remote_check");
			if (config.remote.checkError !== undefined) {
				throw new Error(config.remote.checkError);
			}
			if (config.remote.check !== undefined) {
				return clone(config.remote.check) as DoorReport;
			}
			return {
				ok: true,
				status: 200,
				detail: "the hostname answers as this acornd: the public URL reaches its own sign-in, with no Cloudflare Access redirect",
			};
		},
		async onboardingDone(): Promise<void> {
			record("onboarding_done");
			emitOnboardingFinished();
		},
		async closeWindow(): Promise<void> {
			record("closeWindow");
			if (config.kind === "tauri") {
				window.close();
				return;
			}
			const params = new URLSearchParams(window.location.search);
			params.delete("view");
			const search = params.toString();
			window.history.pushState(
				{},
				"",
				`${window.location.pathname}${search === "" ? "" : `?${search}`}`,
			);
			window.dispatchEvent(new PopStateEvent("popstate"));
		},
		async onOnboardingFinished(handler: () => void): Promise<() => void> {
			onboardingHandlers.add(handler);
			return () => {
				onboardingHandlers.delete(handler);
			};
		},
		async listWorkspaces(): Promise<unknown> {
			record("list_workspaces");
			const override = await prepareMethod(["listWorkspaces", "workspaceListing"]);
			if (override?.empty === true) {
				return {
					workspacesDir: s8WorkspacesDir,
					workspaces: [],
					engines: clone(s8Engines),
				};
			}
			const perGateway = config.gatewayWorkspaceLists[store.activeId];
			if (perGateway !== undefined) return clone(perGateway);
			if (config.workspaceList !== null) return clone(config.workspaceList);
			return clone(fallbackWorkspaceList());
		},
		async loadWorkspaceStatus(workspace: string): Promise<unknown> {
			record("workspace_status", { workspace });
			const override = await prepareMethod([
				"loadWorkspaceStatus",
				"workspaceStatus",
				"status",
			]);
			if (override?.empty === true) return { status: "ready" };
			const script = config.workspaceStatuses[workspace];
			if (script === undefined) return { status: "ready" };
			if (Array.isArray(script)) {
				const index = statusIndexes.get(workspace) ?? 0;
				statusIndexes.set(workspace, index + 1);
				const value = script[Math.min(index, Math.max(script.length - 1, 0))];
				return clone(value ?? { status: "ready" });
			}
			return clone(script);
		},
		async loadWorkspace(workspace: string): Promise<unknown> {
			record("load_workspace", { workspace });
			const override = await prepareMethod(["loadWorkspace", "load_workspace", "workspace"]);
			await passGate(`load_workspace:${workspace}`);
			const error = config.loadWorkspaceErrors[workspace];
			if (error !== undefined) throw new Error(error);
			refreshProviderDataFromStorage();
			const state = workspaceStateRecord(workspace);
			if (state === null) {
				if (override?.empty === true) {
					return {
						workspace: {
							name: workspace,
							title: workspace,
							kind: "personal",
							personal: true,
							running: true,
							status: "ready",
							members: [],
						},
						workspaces: [],
						conversations: [],
					};
				}
				throw new Error(`workspace not found: ${workspace}`);
			}
			rememberStateDraft(workspace, state);
			if (override?.empty === true) {
				const empty = clone(state);
				empty.conversations = [];
				delete empty.conversation;
				delete empty.draft;
				return empty;
			}
			return clone(state);
		},
		async loadEntries(
			workspace: string,
			conversation: string,
			before: string | undefined,
			limit: number,
		): Promise<EntryPage> {
			record("load_entries", {
				workspace,
				conversation,
				before: before ?? null,
				limit,
			});
			const override = await prepareMethod(["loadEntries", "entries"]);
			if (override?.empty === true) return { entries: [], hasMore: false };
			return loadEntriesPage(workspace, conversation, before, limit);
		},
		async subscribeGateway(
			workspace: string,
			conversation: string,
			lazy: boolean,
			handler: (event: GatewayEvent) => void,
		): Promise<() => Promise<void> | void> {
			record("subscribe", { workspace, conversation, lazy });
			const token = ++activeStreamToken;
			activeGatewayStream = { workspace, conversation, token, handler };
			const timers: number[] = [];
			const schedule = (fn: () => void, delay: number) => {
				const handle = window.setTimeout(() => {
					if (token === activeStreamToken) fn();
				}, delay);
				timers.push(handle);
			};
			const state = workspaceStateRecord(workspace) ?? undefined;
			const all = entriesFor(workspace, conversation);
			const windowSize = config.windowSize > 0 ? config.windowSize : 50;
			const windowEntries = all.slice(-windowSize);
			const beforeEntry =
				all.length > windowSize ? all[all.length - windowSize - 1] : undefined;
			const before = entryId(beforeEntry);
			let delay = config.streamDelayMs;
			if (state !== undefined) {
				schedule(
					() => handler({ kind: "state", workspace, conversation, data: clone(state) }),
					delay,
				);
				delay += 1;
			}
			const frame = {
				type: "view",
				conversationId: conversation,
				seq: 1,
				pages: true,
				value: {
					conversation: conversationFromState(workspace, conversation),
					docs: {},
					entries: clone(windowEntries),
					...(before === undefined ? {} : { before }),
				},
			};
			schedule(() => handler({ kind: "frame", workspace, conversation, data: frame }), delay);
			delay += 4;
			const key = entriesKey(workspace, conversation);
			const subscriptionIndex = (streamSubscriptionCounts.get(key) ?? 0) + 1;
			streamSubscriptionCounts.set(key, subscriptionIndex);
			const scripts = config.streamEvents[key] ?? config.streamEvents[conversation] ?? [];
			for (const [eventIndex, script] of scripts.entries()) {
				if (script.once === true && subscriptionIndex > 1) continue;
				if (
					script.minSubscription !== undefined &&
					subscriptionIndex < script.minSubscription
				) {
					continue;
				}
				delay += script.delayMs;
				schedule(() => {
					void passGate(`stream_event:${workspace}/${conversation}:${eventIndex}`).then(
						() => {
							if (token !== activeStreamToken) return;
							handler({
								kind: script.kind,
								workspace,
								conversation,
								data: clone(script.data),
							});
						},
					);
				}, delay);
			}
			return async () => {
				if (token !== activeStreamToken) return;
				activeStreamToken += 1;
				if (activeGatewayStream?.token === token) activeGatewayStream = null;
				for (const handle of timers) window.clearTimeout(handle);
				record("stop_stream");
			};
		},
		async createConversation(workspace: string): Promise<unknown> {
			record("create_conversation", { workspace });
			const error = config.conversationErrors.create;
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			rememberStateDraft(workspace, state);
			const created = createConversationRecord(workspace, state);
			syncActiveConversation(workspace, state, created);
			return clone(state);
		},
		async selectConversation(workspace: string, conversation: string): Promise<unknown> {
			record("select_conversation", { workspace, conversation });
			const error = config.conversationErrors.select;
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			rememberStateDraft(workspace, state);
			const found = findConversationRecord(state, conversation);
			if (found === null) throw new Error(`conversation not found: ${conversation}`);
			syncActiveConversation(workspace, state, found);
			return clone(state);
		},
		async sendMessage(
			workspace: string,
			conversation: string,
			text: string,
			whenBusy?: "followUp" | "steer" | null,
			attachments?: string[],
		): Promise<unknown> {
			record("send_message", {
				workspace,
				conversation,
				text,
				whenBusy: whenBusy ?? null,
				attachments: attachments ?? [],
			});
			await passGate(`send_message:${workspace}/${conversation}`);
			const error =
				config.sendErrors[conversation] ??
				config.sendErrors["*"] ??
				config.conversationErrors.send;
			if (error !== undefined) throw new Error(error);
			clearRunTimers(workspace, conversation);
			patchConversationInState(workspace, conversation, {
				running: true,
				updatedAt: Date.now(),
			});
			const state = mutableWorkspaceState(workspace);
			if (state !== null) {
				rememberStateDraft(workspace, state);
				storeConversationDraft(workspace, state, conversation, {
					updatedAt: Date.now(),
				});
			}
			emitGatewayStreamEvent(
				workspace,
				conversation,
				"state",
				clone(workspaceStatesForActive()[workspace]),
			);
			const scripts = config.sendScripts[conversation] ?? config.sendScripts["*"] ?? [];
			scheduleConversationEvents(workspace, conversation, scripts);
			return { status: "accepted" };
		},
		async uploadAttachment(
			workspace: string,
			name: string,
			mime: string,
			bytes: number[],
		): Promise<{ id: string; name: string; size: number; mime: string }> {
			record("upload_attachment", { workspace, name, mime, bytes });
			await passGate(`upload_attachment:${name}`);
			const error = config.uploadErrors[name] ?? config.uploadErrors["*"];
			if (error !== undefined) throw new Error(error);
			const id = `att-${++uploadCounter}`;
			return { id, name, size: bytes.length, mime };
		},
		async uploadAttachmentFile(
			workspace: string,
			file: File,
		): Promise<{ id: string; name: string; size: number; mime: string }> {
			const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
			return await bridge.uploadAttachment(workspace, file.name, file.type, bytes);
		},
		async withdrawSubmission(
			workspace: string,
			conversation: string,
			submissionId: string,
		): Promise<unknown> {
			record("withdraw_submission", { workspace, conversation, submissionId });
			await passGate("withdraw_submission");
			const error = config.withdrawErrors[submissionId] ?? config.withdrawErrors["*"];
			if (error !== undefined) throw new Error(error);
			return { status: "withdrawn" };
		},
		async abortConversation(workspace: string, conversation: string): Promise<unknown> {
			record("abort_conversation", { workspace, conversation });
			const error =
				config.abortErrors[conversation] ??
				config.abortErrors["*"] ??
				config.conversationErrors.abort;
			if (error !== undefined) throw new Error(error);
			clearRunTimers(workspace, conversation);
			patchConversationInState(workspace, conversation, {
				running: false,
				updatedAt: Date.now(),
			});
			emitGatewayStreamEvent(
				workspace,
				conversation,
				"state",
				clone(workspaceStatesForActive()[workspace]),
			);
			const scripts = config.abortScripts[conversation] ?? config.abortScripts["*"] ?? [];
			scheduleConversationEvents(workspace, conversation, scripts);
			return { status: "aborted" };
		},
		async renameConversation(
			workspace: string,
			conversation: string,
			title: string,
		): Promise<unknown> {
			record("rename_conversation", { workspace, conversation, title });
			const error = conversationActionError("rename", conversation);
			if (error !== undefined) throw new Error(error);
			if (title.trim() === "") throw new Error("title is required");
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const found = findConversationRecord(state, conversation);
			if (found === null) throw new Error(`conversation not found: ${conversation}`);
			rememberStateDraft(workspace, state);
			updateConversationRecord(state, conversation, (entry) => {
				entry.title = title;
			});
			emitWorkspaceState(workspace);
			return clone(state);
		},
		async hideConversation(
			workspace: string,
			conversation: string,
			hidden: boolean,
		): Promise<unknown> {
			record("hide_conversation", { workspace, conversation, hidden });
			const error = conversationActionError("hide", conversation);
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const found = findConversationRecord(state, conversation);
			if (found === null) throw new Error(`conversation not found: ${conversation}`);
			rememberStateDraft(workspace, state);
			const active = asRecord(state.conversation);
			const activeId = active === null ? "" : String(active.id ?? "");
			updateConversationRecord(state, conversation, (entry) => {
				entry.hidden = hidden;
			});
			if (hidden && activeId === conversation) {
				const conversations = Array.isArray(state.conversations) ? state.conversations : [];
				const next = conversations.find((item) => {
					const entry = asRecord(item);
					return entry !== null && entry.hidden !== true;
				});
				const nextRecord = asRecord(next);
				if (nextRecord !== null) {
					syncActiveConversation(workspace, state, nextRecord);
				} else {
					const created = createConversationRecord(workspace, state);
					syncActiveConversation(workspace, state, created);
				}
			}
			return clone(state);
		},
		async forkConversation(
			workspace: string,
			conversation: string,
			at: string,
		): Promise<unknown> {
			record("fork_conversation", { workspace, conversation, at });
			const error = conversationActionError("fork", conversation);
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const parent = findConversationRecord(state, conversation);
			if (parent === null) throw new Error(`conversation not found: ${conversation}`);
			rememberStateDraft(workspace, state);
			const forkCounter = createConversationRecord(workspace, state);
			const forkId = String(forkCounter.id ?? "");
			const forkRecord = {
				...forkCounter,
				title: `Fork of ${String(parent.title ?? "Untitled")}`,
				parent: undefined,
				root: true,
			};
			if (Array.isArray(state.conversations)) {
				state.conversations = state.conversations.map((item) => {
					const entry = asRecord(item);
					return entry !== null && String(entry.id) === forkId ? forkRecord : item;
				});
			}
			syncActiveConversation(workspace, state, forkRecord);
			state.subagent = false;
			const atNumber = Number(at);
			const copied = entriesFor(workspace, conversation).filter((entry) => {
				const id = entryId(entry);
				if (id === undefined) return false;
				if (!Number.isFinite(atNumber)) return true;
				return Number(id) <= atNumber;
			});
			const map = entriesMapForActive();
			map[entriesKey(workspace, forkId)] = clone(copied);
			return clone(state);
		},
		async compactConversation(workspace: string, conversation: string): Promise<unknown> {
			record("compact_conversation", { workspace, conversation });
			const error = conversationActionError("compact", conversation);
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const found = findConversationRecord(state, conversation);
			if (found === null) throw new Error(`conversation not found: ${conversation}`);
			emitWorkspaceState(workspace);
			return clone(state);
		},
		async compactPreview(workspace: string, conversation: string): Promise<unknown> {
			record("compact_preview", { workspace, conversation });
			const error = conversationActionError("compactPreview", conversation);
			if (error !== undefined) throw new Error(error);
			const entries = entriesFor(workspace, conversation);
			const turns = entries.filter((entry) => {
				const recordValue = asRecord(entry);
				const kind = recordValue === null ? "" : String(recordValue.kind ?? "");
				return kind === "acornd.message" || kind === "pi.user";
			}).length;
			return { conversationId: conversation, entries: entries.length, turns };
		},
		async saveDraft(
			workspace: string,
			conversation: string,
			text: string,
			attachments: unknown[],
			keepalive?: boolean,
		): Promise<unknown> {
			record("save_draft", { workspace, conversation, text, attachments });
			if (keepalive === true) {
				record("save_draft_keepalive", { workspace, conversation, text, attachments });
			}
			const error = conversationActionError("draft", conversation);
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const stored =
				text === "" && attachments.length === 0
					? { updatedAt: Date.now() }
					: { text, attachments, updatedAt: Date.now() };
			storeConversationDraft(workspace, state, conversation, stored);
			emitWorkspaceState(workspace);
			return clone(stored);
		},
		async fetchCommands(workspace: string): Promise<SlashCommand[]> {
			record("fetch_commands", { workspace });
			return clone(slashCommands);
		},
		async answerSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
			input: SecretAnswerInput | SecretRemoveInput,
		): Promise<{ restartRequired?: boolean }> {
			record("answer_secret_request", { workspace, conversation, requestId, input });
			const error = config.secretErrors.answer;
			if (error !== undefined) throw new Error(error);
			return {};
		},
		async cancelSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
		): Promise<void> {
			record("cancel_secret_request", { workspace, conversation, requestId });
			const error = config.secretErrors.cancel;
			if (error !== undefined) throw new Error(error);
		},
		async setConversationAgent(
			workspace: string,
			conversation: string,
			change: unknown,
		): Promise<unknown> {
			const recordChange = asRecord(change) ?? {};
			const payload = {
				workspace,
				conversation,
				provider: recordChange.provider ?? null,
				modelId: recordChange.modelId ?? null,
				thinkingLevel: recordChange.thinkingLevel ?? null,
				definition: recordChange.definition ?? null,
			};
			record("set_conversation_agent", payload);
			const error = conversationActionError("agent", conversation);
			if (error !== undefined) throw new Error(error);
			const state = mutableWorkspaceState(workspace);
			if (state === null) throw new Error(`workspace not found: ${workspace}`);
			const found = findConversationRecord(state, conversation);
			if (found === null) throw new Error(`conversation not found: ${conversation}`);
			applyAgentChange(state, recordChange);
			emitWorkspaceState(workspace);
			return clone(state);
		},
		async providerCatalog(workspace: string): Promise<unknown> {
			record("provider_catalog", { workspace });
			const override = await prepareMethod(["providerCatalog", "provider_catalog"]);
			await passGate("provider_catalog");
			providerError("catalog");
			if (override?.empty === true) return { providers: [] };
			return clone(providerCatalogData ?? { providers: [] });
		},
		async providerAllowlist(): Promise<unknown> {
			record("provider_allowlist");
			providerError("allowlist");
			return { providers: clone(providerAllowlistData) };
		},
		async setProviderAllowlist(provider: string, models: string[]): Promise<unknown> {
			record("set_provider_allowlist", { provider, models });
			providerError("setAllowlist");
			if (models.length === 0) {
				delete providerAllowlistData[provider];
			} else {
				providerAllowlistData[provider] = clone(models);
			}
			syncWorkspaceProviders();
			persistProviderData();
			return { providers: clone(providerAllowlistData) };
		},
		async startProviderLogin(
			workspace: string,
			providerId: string,
			authType: ProviderAuthType,
		): Promise<string> {
			record("start_provider_login", { workspace, providerId, authType });
			const startError =
				config.providerStartErrors[`${providerId}:${authType}`] ??
				config.providerStartErrors[providerId];
			if (startError !== undefined) throw new Error(startError);
			clearProviderAuthTimers();
			providerAuthGeneration += 1;
			const generation = providerAuthGeneration;
			const authId = `auth-${++providerAuthCounter}`;
			const scripts =
				config.providerAuthScripts[`${providerId}:${authType}`] ??
				config.providerAuthScripts[providerId] ??
				[];
			const emit = (script: FakeProviderAuthScript) => {
				if (generation !== providerAuthGeneration || providerAuthHandler === null) return;
				const handler = providerAuthHandler;
				if (script.streamError !== undefined) {
					handler({ kind: "error", workspace, message: script.streamError });
					return;
				}
				if (script.event === undefined) return;
				const event = clone(script.event);
				if (event.kind === "done") {
					setProviderAuthenticated(providerId, authType, true);
				}
				handler({ kind: "auth", workspace, authId, event });
			};
			for (const script of scripts) {
				if (script.immediate === true) {
					emit(script);
				} else {
					const handle = window.setTimeout(() => {
						const index = providerAuthTimers.indexOf(handle);
						if (index >= 0) providerAuthTimers.splice(index, 1);
						emit(script);
					}, script.delayMs ?? config.providerAuthDelayMs);
					providerAuthTimers.push(handle);
				}
			}
			return authId;
		},
		async logoutProvider(workspace: string, providerId: string): Promise<unknown> {
			record("provider_logout", { workspace, providerId });
			providerError("logout");
			setProviderAuthenticated(providerId, undefined, false);
			return clone(providerStateData ?? {});
		},
		async refreshProviders(workspace: string): Promise<unknown> {
			record("refresh_providers", { workspace });
			providerError("refresh");
			if (config.providerCatalogAfterRefresh !== null) {
				providerCatalogData = clone(config.providerCatalogAfterRefresh);
			}
			if (config.providerStateAfterRefresh !== null) {
				providerStateData = clone(config.providerStateAfterRefresh);
			}
			syncWorkspaceProviders();
			persistProviderData();
			return clone(providerStateData ?? {});
		},
		async answerProviderAuth(
			workspace: string,
			authId: string,
			promptId: string,
			value: string,
			cancelled: boolean,
		): Promise<unknown> {
			record("answer_provider_auth", { workspace, authId, promptId, value, cancelled });
			providerError("answer");
			return { ok: true };
		},
		async cancelProviderAuth(workspace: string, authId: string): Promise<unknown> {
			record("cancel_provider_auth", { workspace, authId });
			providerError("cancel");
			providerAuthGeneration += 1;
			clearProviderAuthTimers();
			return { ok: true };
		},
		async subscribeProviderAuth(
			workspace: string,
			handler: (payload: ProviderAuthPayload) => void,
		): Promise<() => Promise<void> | void> {
			record("subscribe_provider_auth", { workspace });
			providerError("subscribe");
			providerAuthHandler = handler;
			return async () => {
				if (providerAuthHandler === handler) {
					providerAuthHandler = null;
					providerAuthGeneration += 1;
					clearProviderAuthTimers();
				}
				record("stop_provider_auth");
			};
		},
		async openUrl(url: string): Promise<void> {
			record("open_url", { url });
			providerError("openUrl");
		},
		async setInstallDefaultModel(provider: string, modelId: string): Promise<unknown> {
			record("set_install_default_model", { provider, modelId });
			providerError("defaultModel");
			updateWorkspaceDefaultModel(provider, modelId);
			persistProviderData();
			return clone(providerStateData ?? {});
		},
		async setInstallDefaultThinking(level: string): Promise<unknown> {
			record("set_install_default_thinking", { level });
			providerError("defaultThinking");
			updateWorkspaceDefaultField("thinking", level);
			persistProviderData();
			return clone(providerStateData ?? {});
		},
		async setInstallDefaultAgent(definition: string): Promise<unknown> {
			record("set_install_default_agent", { definition });
			providerError("defaultAgent");
			updateWorkspaceDefaultField("agent", definition);
			persistProviderData();
			return clone(providerStateData ?? {});
		},
		async createWorkspace(body: unknown): Promise<WorkspacesListing> {
			record("create_workspace", { body });
			await s8Prepare("createWorkspace");
			const input = asRecord(body) ?? {};
			const titleInput = s8Text(input.title).trim();
			const nameInput = s8Text(input.name).trim();
			const title =
				titleInput !== "" ? titleInput : nameInput !== "" ? nameInput : "Workspace";
			const name = s8Slug(nameInput !== "" ? nameInput : title);
			const kind = s8Text(input.kind, "room");
			const personal = kind === "personal";
			const defaultEngine =
				s8Engines.find((engine) => engine.default === true)?.name ??
				s8Engines.find((engine) => engine.installed === true)?.name ??
				"bwrap";
			const created: WorkspaceEntry = {
				name,
				path: s8WorkspacePath(name),
				title,
				personal,
				kind,
				members: [
					{
						email: config.email !== "" ? config.email : "marcelo@waisman.dev",
						role: "owner",
					},
				],
				image: s8Text(input.image),
				network: s8Text(input.network, "on"),
				private: s8Bool(input.private),
				keep_alive: s8Bool(input.keep_alive),
				engine: s8Text(input.engine, defaultEngine),
				disable_vm_nesting: s8Bool(input.disable_vm_nesting),
				disable_devices: s8Bool(input.disable_devices),
				running: true,
				can_administer: true,
				status: "ready",
				stage: "",
				error: "",
			};
			s8Workspaces = [...s8Workspaces, created];
			return s8Listing();
		},
		async updateWorkspace(workspace: string, patch: unknown): Promise<WorkspacesListing> {
			record("update_workspace", { workspace, patch });
			await s8Prepare("updateWorkspace");
			const entry = s8Workspaces.find((item) => item.name === workspace);
			if (entry !== undefined) {
				const input = asRecord(patch) ?? {};
				if (typeof input.title === "string") entry.title = input.title;
				if (typeof input.kind === "string") {
					entry.kind = input.kind;
					entry.personal = input.kind === "personal";
				}
				if (typeof input.image === "string") entry.image = input.image;
				if (typeof input.network === "string") entry.network = input.network;
				if (typeof input.private === "boolean") entry.private = input.private;
				if (typeof input.keep_alive === "boolean") entry.keep_alive = input.keep_alive;
				if (typeof input.engine === "string") entry.engine = input.engine;
				if (typeof input.disable_vm_nesting === "boolean") {
					entry.disable_vm_nesting = input.disable_vm_nesting;
				}
				if (typeof input.disable_devices === "boolean") {
					entry.disable_devices = input.disable_devices;
				}
				if (typeof input.running === "boolean") entry.running = input.running;
				if (typeof input.status === "string") entry.status = input.status;
				if (typeof input.stage === "string") entry.stage = input.stage;
				if (typeof input.error === "string") entry.error = input.error;
			}
			return s8Listing();
		},
		async removeWorkspace(workspace: string): Promise<WorkspacesListing> {
			record("remove_workspace", { workspace });
			await s8Prepare("removeWorkspace");
			s8Workspaces = s8Workspaces.filter((item) => item.name !== workspace || item.personal);
			return s8Listing();
		},
		async addWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			record("add_workspace_member", { workspace, email });
			await s8Prepare("addWorkspaceMember");
			const entry = s8Workspaces.find((item) => item.name === workspace);
			const address = email.trim();
			if (entry !== undefined && address !== "") {
				const members = entry.members ?? [];
				if (!members.some((member) => member.email === address)) {
					entry.members = [...members, { email: address, role: "guest" }];
				}
			}
			return s8Listing();
		},
		async removeWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			record("remove_workspace_member", { workspace, email });
			await s8Prepare("removeWorkspaceMember");
			const entry = s8Workspaces.find((item) => item.name === workspace);
			const address = email.trim();
			if (entry !== undefined) {
				entry.members = (entry.members ?? []).filter(
					(member) => member.email !== address || member.role === "owner",
				);
			}
			return s8Listing();
		},
		async workspaceSupportPreview(workspace: string): Promise<WorkspaceSupportPreview> {
			record("workspace_support_preview", { workspace });
			await s8Prepare("workspaceSupportPreview");
			return clone({
				...s8SupportPreview,
				workspace: workspace !== "" ? workspace : s8SupportPreview.workspace,
			});
		},
		async downloadWorkspaceSupport(workspace: string): Promise<SupportBundleReceipt> {
			record("download_workspace_support", { workspace });
			await s8Prepare("downloadWorkspaceSupport");
			if (s8SupportReceipt !== undefined) return clone(s8SupportReceipt);
			return {
				path:
					s8SupportPath !== ""
						? s8SupportPath
						: `/tmp/acornd-support-${workspace}.tar.gz`,
			};
		},
		async workspaceListing(): Promise<WorkspacesListing> {
			record("list_workspaces");
			const override = await s8Prepare("workspaceListing");
			if (override?.empty === true) {
				return {
					workspacesDir: s8WorkspacesDir,
					workspaces: [],
					engines: clone(s8Engines),
				};
			}
			return s8Listing();
		},
		async listRuns(): Promise<RunsAnswer> {
			record("list_runs");
			const override = await s8Prepare("listRuns");
			if (override?.empty === true) return { runs: [] };
			return clone({ runs: s8Runs });
		},
		async setWorkspaceDefaultModel(
			workspace: string,
			provider: string,
			modelId: string,
		): Promise<DefaultsState> {
			record("set_workspace_default_model", { workspace, provider, modelId });
			await s8Prepare("setWorkspaceDefaultModel");
			s8Defaults.workspaceDefaults.model = { provider, modelId };
			s8Defaults.defaultModel = {
				...(s8Defaults.defaultModel ?? { provider, modelId }),
				provider,
				modelId,
			};
			s8Defaults.origins = { ...s8Defaults.origins, model: "workspace" };
			const layerPath = `${s8WorkspacePath(workspace)}/.acornd/defaults.json`;
			const existingLayer = s8Defaults.defaults.find((trace) => trace.layer === "workspace");
			const contributes = {
				...(asRecord(existingLayer?.contributes) ?? {}),
				model: `${provider}/${modelId}`,
			};
			s8Defaults.defaults = [
				...s8Defaults.defaults.filter((trace) => trace.layer !== "workspace"),
				{ layer: "workspace", path: layerPath, contributes },
			];
			return clone(s8Defaults);
		},
		async setWorkspaceDefaultThinking(
			workspace: string,
			level: string,
		): Promise<DefaultsState> {
			record("set_workspace_default_thinking", { workspace, level });
			await s8Prepare("setWorkspaceDefaultThinking");
			s8Defaults.workspaceDefaults.thinking = level;
			s8Defaults.defaultThinking = level;
			s8Defaults.origins = { ...s8Defaults.origins, thinking: "workspace" };
			const layerPath = `${s8WorkspacePath(workspace)}/.acornd/defaults.json`;
			const existingLayer = s8Defaults.defaults.find((trace) => trace.layer === "workspace");
			const contributes = {
				...(asRecord(existingLayer?.contributes) ?? {}),
				thinking: level,
			};
			s8Defaults.defaults = [
				...s8Defaults.defaults.filter((trace) => trace.layer !== "workspace"),
				{ layer: "workspace", path: layerPath, contributes },
			];
			return clone(s8Defaults);
		},
		async setWorkspaceDefaultAgent(
			workspace: string,
			definition: string,
		): Promise<DefaultsState> {
			record("set_workspace_default_agent", { workspace, definition });
			await s8Prepare("setWorkspaceDefaultAgent");
			s8Defaults.workspaceDefaults.agent = definition;
			s8Defaults.defaultAgent = definition;
			s8Defaults.origins = { ...s8Defaults.origins, agent: "workspace" };
			const layerPath = `${s8WorkspacePath(workspace)}/.acornd/defaults.json`;
			const existingLayer = s8Defaults.defaults.find((trace) => trace.layer === "workspace");
			const contributes = {
				...(asRecord(existingLayer?.contributes) ?? {}),
				agent: definition,
			};
			s8Defaults.defaults = [
				...s8Defaults.defaults.filter((trace) => trace.layer !== "workspace"),
				{ layer: "workspace", path: layerPath, contributes },
			];
			return clone(s8Defaults);
		},
		async workspaceAgents(workspace: string): Promise<AgentsData> {
			record("workspace_agents", { workspace });
			const override = await s8Prepare("workspaceAgents");
			if (override?.empty === true) return { defaults: [], skills: [], agents: [] };
			return clone(s8AgentsData);
		},
		async reloadAgents(workspace: string): Promise<DefaultsState> {
			record("reload_agents", { workspace });
			await s8Prepare("reloadAgents");
			s8Defaults.agents = s8AgentsData.agents.map((agent) => ({
				name: agent.name,
				description: agent.description,
				source: agent.source,
				layer: agent.layer,
			}));
			s8Defaults.skills = clone(s8AgentsData.skills);
			return clone(s8Defaults);
		},
		async listSecrets(workspace: string): Promise<SecretsAnswer> {
			record("list_secrets", { workspace });
			const override = await s8Prepare("listSecrets");
			if (override?.empty === true) {
				return { workspace: s8Secrets.workspace, global: [], own: [], effective: [] };
			}
			if (s8Secrets.workspace === undefined && workspace !== "") {
				s8Secrets = {
					...s8Secrets,
					workspace: { name: workspace, path: s8WorkspacePath(workspace) },
				};
			}
			return s8SecretsAnswer();
		},
		async putSecret(workspace: string, scope: string, body: unknown): Promise<unknown> {
			record("put_secret", { workspace, scope, body });
			await s8Prepare("putSecret");
			const input = asRecord(body) ?? {};
			const name = s8Text(input.name).trim();
			if (name !== "") {
				const isGlobal = scope === "global" || scope === "install";
				const workspaceName = s8Secrets.workspace?.name ?? workspace;
				const workspaceValue = s8Secrets.workspace?.path ?? s8WorkspacePath(workspaceName);
				if (!isGlobal && s8Secrets.workspace === undefined) {
					s8Secrets = {
						...s8Secrets,
						workspace: { name: workspaceName, path: workspaceValue },
					};
				}
				const list = isGlobal ? s8Secrets.global : s8Secrets.own;
				const existing = list.find((secret) => secret.name === name);
				const substitutionInput = asRecord(input.substitution);
				const existingSubstitution = existing?.substitution;
				const substitution =
					substitutionInput !== null
						? {
								headers: s8Bool(substitutionInput.headers),
								query: s8Bool(substitutionInput.query),
								body: s8Bool(substitutionInput.body),
							}
						: existingSubstitution !== undefined
							? clone(existingSubstitution)
							: { headers: true, query: false, body: false };
				const descriptionInput = s8Text(input.description);
				const placeholderInput =
					typeof input.placeholder === "string" ? input.placeholder : undefined;
				const formatInput =
					typeof input.format === "string" ? input.format.trim() : undefined;
				const storedPlaceholder =
					placeholderInput !== undefined
						? placeholderInput
						: (existing?.placeholder ?? "");
				const placeholder =
					storedPlaceholder !== "" ? storedPlaceholder : `$ACORND_${name}`;
				const format = formatInput !== undefined ? formatInput : (existing?.format ?? "");
				const next: SecretMeta = {
					name,
					description:
						descriptionInput !== "" ? descriptionInput : (existing?.description ?? ""),
					scope: isGlobal ? "global" : "workspace",
					workspace: isGlobal ? undefined : workspaceValue,
					hosts: Array.isArray(input.hosts)
						? s8Strings(input.hosts)
						: clone(existing?.hosts ?? []),
					substitution,
					placeholder,
					...(format === "" ? {} : { format }),
					allowEnv:
						typeof input.allowEnv === "boolean"
							? input.allowEnv
							: (existing?.allowEnv ?? true),
					rotatedAt: s8NowIso(),
					overrides: false,
					overridden: false,
					source: undefined,
				};
				const kept = list.filter((secret) => secret.name !== name);
				if (isGlobal) {
					s8Secrets = { ...s8Secrets, global: [...kept, next] };
				} else {
					s8Secrets = { ...s8Secrets, own: [...kept, next] };
				}
				s8RebuildSecrets();
			}
			return s8SecretsAnswer();
		},
		async rotateSecret(
			workspace: string,
			scope: string,
			name: string,
			value: string,
		): Promise<unknown> {
			record("rotate_secret", { workspace, scope, name, value });
			await s8Prepare("rotateSecret");
			const list =
				scope === "global" || scope === "install" ? s8Secrets.global : s8Secrets.own;
			const target = list.find((secret) => secret.name === name);
			if (target !== undefined) target.rotatedAt = s8NowIso();
			s8RebuildSecrets();
			return s8SecretsAnswer();
		},
		async deleteSecret(workspace: string, scope: string, name: string): Promise<unknown> {
			record("delete_secret", { workspace, scope, name });
			await s8Prepare("deleteSecret");
			if (scope === "global" || scope === "install") {
				s8Secrets = {
					...s8Secrets,
					global: s8Secrets.global.filter((secret) => secret.name !== name),
				};
			} else {
				s8Secrets = {
					...s8Secrets,
					own: s8Secrets.own.filter((secret) => secret.name !== name),
				};
			}
			s8RebuildSecrets();
			return s8SecretsAnswer();
		},
		async listPeople(): Promise<PeopleAnswer> {
			record("list_people");
			const override = await s8Prepare("listPeople");
			if (override?.empty === true) return { people: [] };
			return s8PeopleAnswer();
		},
		async addPerson(body: unknown): Promise<PersonLinkAnswer> {
			record("add_person", { body });
			requireRecent();
			await s8Prepare("addPerson");
			const input = asRecord(body) ?? {};
			const email = s8Text(input.email).trim();
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			if (email !== "" && s8FindPerson(email) === undefined) {
				const name = s8Text(input.name).trim();
				s8People = [
					...s8People,
					{
						email,
						name: name === "" ? undefined : name,
						role: "member",
						state: "invited",
						models: Array.isArray(input.models) ? s8Strings(input.models) : [],
						can_create: typeof input.can_create === "boolean" ? input.can_create : true,
						created: s8Today(),
						has_password: false,
						link: { kind: "invite", expires },
					},
				];
			}
			return s8LinkAnswer("invite", expires);
		},
		async createInviteLink(email: string): Promise<PersonLinkAnswer> {
			record("create_invite_link", { email });
			requireRecent();
			await s8Prepare("createInviteLink");
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			const person = s8FindPerson(email);
			if (person !== undefined) person.link = { kind: "invite", expires };
			return s8LinkAnswer("invite", expires);
		},
		async createResetLink(email: string): Promise<PersonLinkAnswer> {
			record("create_reset_link", { email });
			requireRecent();
			await s8Prepare("createResetLink");
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			const person = s8FindPerson(email);
			if (person !== undefined) person.link = { kind: "reset", expires };
			return s8LinkAnswer("reset", expires);
		},
		async revokePersonSessions(email: string): Promise<PeopleAnswer> {
			record("revoke_person_sessions", { email });
			requireRecent();
			await s8Prepare("revokePersonSessions");
			return s8PeopleAnswer();
		},
		async revokePerson(email: string): Promise<PeopleAnswer> {
			record("revoke_person", { email });
			requireRecent();
			await s8Prepare("revokePerson");
			const person = s8FindPerson(email);
			if (person !== undefined) {
				person.state = "revoked";
				person.has_password = false;
				person.passkeys = undefined;
				person.link = undefined;
			}
			return s8PeopleAnswer();
		},
		async restorePerson(email: string): Promise<PeopleAnswer> {
			record("restore_person", { email });
			requireRecent();
			await s8Prepare("restorePerson");
			const person = s8FindPerson(email);
			if (person !== undefined) {
				person.state = "invited";
				person.has_password = false;
				person.passkeys = undefined;
				person.link = undefined;
			}
			return s8PeopleAnswer();
		},
		async setPersonModels(email: string, models: string[]): Promise<PeopleAnswer> {
			record("set_person_models", { email, models });
			requireRecent();
			await s8Prepare("setPersonModels");
			const person = s8FindPerson(email);
			if (person !== undefined) person.models = clone(models);
			return s8PeopleAnswer();
		},
		async setPersonCanCreate(email: string, canCreate: boolean): Promise<PeopleAnswer> {
			record("set_person_can_create", { email, canCreate });
			requireRecent();
			await s8Prepare("setPersonCanCreate");
			const person = s8FindPerson(email);
			if (person !== undefined) person.can_create = canCreate;
			return s8PeopleAnswer();
		},
		async updateStatus(): Promise<UpdateStatus> {
			record("update_status");
			const override = await s8Prepare("updateStatus");
			if (override?.empty === true) return {};
			return s8StatusAnswer();
		},
		async updateReleases(includePrerelease: boolean, limit = 20): Promise<UpdateRelease[]> {
			record("update_releases", { includePrerelease, limit });
			const override = await s8Prepare("updateReleases");
			if (override?.empty === true) return [];
			return clone(
				s8Releases
					.filter((release) => includePrerelease || !release.prerelease)
					.slice(0, limit),
			);
		},
		async updateRelease(tag: string): Promise<UpdateRelease> {
			record("update_release", { tag });
			await s8Prepare("updateRelease");
			const found = s8Releases.find((release) => release.tag === tag);
			if (found === undefined) throw new Error(`release ${tag} not found`);
			return clone({
				...found,
				relation: tag === s8UpdateStatus.current ? "running" : found.relation,
			});
		},
		async updateNotes(tags: string[]): Promise<Record<string, string>> {
			record("update_notes", { tags });
			await s8Prepare("updateNotes");
			const notes: Record<string, string> = {};
			for (const tag of tags) {
				const note = s8ReleaseNotes[tag];
				if (note !== undefined) notes[tag] = note;
			}
			return notes;
		},
		async checkUpdate(): Promise<UpdateStatus> {
			record("check_update");
			await s8Prepare("checkUpdate");
			const latest = s8UpdateStatus.latest;
			const current = s8UpdateStatus.current;
			const available =
				latest !== undefined &&
				current !== undefined &&
				latest !== "" &&
				latest !== current;
			s8UpdateStatus = {
				...s8UpdateStatus,
				checking: false,
				failed: "",
				available,
			};
			return s8StatusAnswer();
		},
		async applyUpdate(options?: {
			tag?: string | undefined;
			drain?: "wait" | "stop" | undefined;
			cleanVMs?: boolean | undefined;
		}): Promise<UpdateStatus> {
			const args = {
				tag: options?.tag ?? null,
				drain: options?.drain ?? null,
				cleanVMs: options?.cleanVMs ?? null,
			};
			record("apply_update", args);
			await s8Prepare("applyUpdate");
			s8UpdateStatus = {
				...s8UpdateStatus,
				latest: options?.tag ?? s8UpdateStatus.latest,
				restartRequired: true,
				available: false,
				failed: "",
				...(options?.drain === undefined ? {} : { runsActive: false, runs: [] }),
			};
			return s8StatusAnswer();
		},
		async restartUpdate(): Promise<unknown> {
			record("restart_update");
			await s8Prepare("restartUpdate");
			if (s8Config.swapOnRestart === true) {
				s8UpdateStatus = {
					...s8UpdateStatus,
					current: s8UpdateStatus.latest ?? s8UpdateStatus.current,
					restartRequired: false,
					available: false,
				};
			}
			return { restarting: true };
		},
		async rollbackUpdate(): Promise<UpdateStatus> {
			record("rollback_update");
			await s8Prepare("rollbackUpdate");
			const latest = s8UpdateStatus.latest;
			const current = s8UpdateStatus.current;
			const available =
				latest !== undefined &&
				current !== undefined &&
				latest !== "" &&
				latest !== current;
			s8UpdateStatus = {
				...s8UpdateStatus,
				restartRequired: false,
				failed: "",
				checking: false,
				available,
			};
			return s8StatusAnswer();
		},
		async setUpdateSettings(settings: {
			channel?: string | undefined;
			autoCheck?: boolean | undefined;
		}): Promise<UpdateStatus> {
			record("set_update_settings", {
				channel: settings.channel ?? null,
				autoCheck: settings.autoCheck ?? null,
			});
			await s8Prepare("setUpdateSettings");
			s8UpdateStatus = {
				...s8UpdateStatus,
				...(typeof settings.channel === "string" ? { channel: settings.channel } : {}),
				...(typeof settings.autoCheck === "boolean"
					? { autoCheck: settings.autoCheck }
					: {}),
			};
			return s8StatusAnswer();
		},

		gateways: {
			read(): GatewayStore {
				return clone(store);
			},
			subscribe(listener: () => void): () => void {
				listeners.add(listener);
				return () => {
					listeners.delete(listener);
				};
			},
			async switch(id: string): Promise<void> {
				if (config.kind === "tauri") {
					record("switch_gateway", { id });
					const target = store.gateways.find((gateway) => gateway.id === id);
					if (target === undefined) return;
					const pending: Gateway[] = store.gateways.map((gateway) => {
						if (gateway.id === id) return { ...gateway, state: "connecting" };
						if (gateway.state === "connected" || gateway.state === "connecting") {
							return { ...gateway, state: "saved" };
						}
						return gateway;
					});
					applyTauriStore({ gateways: pending, activeId: id }, true);
					await new Promise<void>((resolve) => {
						window.setTimeout(resolve, config.switchDelayMs);
					});
					if (store.activeId !== id) return;
					const latest = store.gateways.find((gateway) => gateway.id === id);
					if (latest === undefined) return;
					const state = outcomeFor(latest, "connected");
					const gateways: Gateway[] = store.gateways.map((gateway) =>
						gateway.id === id
							? {
									...gateway,
									state,
									...(state === "connected"
										? { email: gateway.email ?? config.email }
										: {}),
								}
							: gateway,
					);
					applyTauriStore({ gateways, activeId: id }, true);
					return;
				}
				record("gateways.switch", id);
				switchLocal(id);
			},
			async check(id: string): Promise<GatewayState> {
				if (config.kind === "tauri") {
					record("check_gateway", { id });
					await new Promise<void>((resolve) => {
						window.setTimeout(resolve, config.checkDelayMs);
					});
					const target = store.gateways.find((gateway) => gateway.id === id);
					if (target === undefined) return "saved";
					const state = checkOutcomeFor(target, store.activeId);
					const gateways: Gateway[] = store.gateways.map((gateway) =>
						gateway.id === id
							? {
									...gateway,
									state,
									...(state === "connected" || state === "saved"
										? { email: gateway.email ?? config.email }
										: {}),
								}
							: gateway,
					);
					applyTauriStore({ gateways, activeId: store.activeId }, true);
					return state;
				}
				record("gateways.check", id);
				await new Promise<void>((resolve) => {
					window.setTimeout(resolve, config.checkDelayMs);
				});
				const gateway = store.gateways.find((entry) => entry.id === id);
				if (gateway === undefined) return "saved";
				const state =
					config.outcomes[id] ??
					(gateway.address.includes("unreachable") || id === "studio"
						? "offline"
						: store.activeId === id
							? "connected"
							: "saved");
				mutate((draft) => {
					const entry = draft.gateways.find((item) => item.id === id);
					if (entry === undefined) return;
					entry.state = state;
					if (state === "connected") entry.email = entry.email ?? config.email;
				});
				return state;
			},
			async add(input: ConnectInput): Promise<ConnectResult> {
				if (config.kind === "web" && config.capabilities.host === "mobile") {
					const address = input.address.trim();
					if (address === "") {
						return { ok: false, error: "Gateway address is required" };
					}
					let origin: string;
					try {
						const parsed = new URL(address);
						if (parsed.protocol !== "https:") {
							return { ok: false, error: "Gateway address must use https://" };
						}
						origin = parsed.origin;
					} catch {
						return { ok: false, error: "Gateway address must start with https://" };
					}
					record("mobile_gateway_set", { address: origin });
					return { ok: true, id: "web" };
				}
				if (config.kind === "tauri") {
					const address = input.address.trim();
					const label = input.name.trim();
					if (input.email !== undefined || input.password !== undefined) {
						const email = (input.email ?? "").trim();
						const password = input.password ?? "";
						record("connect_gateway_password", {
							address,
							email,
							password,
							...(label === "" ? {} : { label }),
						});
						await new Promise<void>((resolve) => {
							window.setTimeout(resolve, config.addDelayMs);
						});
						if (address === "") {
							return { ok: false, error: config.connectErrors.addressRequired };
						}
						if (email === "") {
							return { ok: false, error: "Email is required" };
						}
						if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
							return { ok: false, error: `"${email}" is not an email address` };
						}
						if (password === "") {
							return { ok: false, error: "Password is required" };
						}
						if (address.includes("unreachable")) {
							return { ok: false, error: config.connectErrors.unreachable };
						}
						if (
							config.session.password !== undefined &&
							password !== config.session.password
						) {
							return { ok: false, error: config.connectErrors.badPassword };
						}
						if (password.length < 12) {
							return { ok: false, error: "password must be at least 12 characters" };
						}
						const existing = store.gateways.find(
							(gateway) => gateway.address === address,
						);
						const name = label || existing?.name || nameFromAddress(address);
						const id = existing?.id ?? uniqueId(name);
						sessionSetup = false;
						sessionSignedIn = true;
						sessionVerified = true;
						sessionEmail = email;
						const gateway: Gateway = {
							id,
							name,
							address,
							state: "connected",
							email,
						};
						const gateways: Gateway[] = store.gateways.map((entry) =>
							entry.id === id ? gateway : entry,
						);
						if (existing === undefined) gateways.push(gateway);
						applyTauriStore({ gateways, activeId: id }, true);
						return { ok: true, id };
					}
					const token = input.token.trim();
					record("connect_gateway", {
						address,
						token,
						...(label === "" ? {} : { label }),
					});
					await new Promise<void>((resolve) => {
						window.setTimeout(resolve, config.addDelayMs);
					});
					if (address === "") {
						return { ok: false, error: config.connectErrors.addressRequired };
					}
					if (token === "") {
						return { ok: false, error: config.connectErrors.tokenRequired };
					}
					if (address.includes("unreachable")) {
						return { ok: false, error: config.connectErrors.unreachable };
					}
					if (token.toLowerCase() === "wrong") {
						return { ok: false, error: config.connectErrors.badToken };
					}
					const existing = store.gateways.find((gateway) => gateway.address === address);
					const name = label || existing?.name || nameFromAddress(address);
					const id = existing?.id ?? uniqueId(name);
					const gateway: Gateway = {
						id,
						name,
						address,
						state: "connected",
						...(config.email === "" ? {} : { email: config.email }),
					};
					const gateways: Gateway[] = store.gateways.map((entry) =>
						entry.id === id ? gateway : entry,
					);
					if (existing === undefined) gateways.push(gateway);
					applyTauriStore({ gateways, activeId: id }, true);
					return { ok: true, id };
				}
				record("gateways.add", { ...input });
				const address = input.address.trim();
				const token = input.token.trim();
				if (address === "") return { ok: false, error: "Address is required" };
				if (token === "") return { ok: false, error: "Token or setup code is required" };
				await new Promise<void>((resolve) => {
					window.setTimeout(resolve, config.addDelayMs);
				});
				if (address.includes("unreachable")) {
					return { ok: false, error: "No answer from this address" };
				}
				if (token.toLowerCase() === "wrong") {
					return {
						ok: false,
						error: "that is not this install's token or its setup code: read it again with acornd token",
					};
				}
				const existing = store.gateways.find((gateway) => gateway.address === address);
				if (existing !== undefined) {
					switchLocal(existing.id);
					return { ok: true, id: existing.id };
				}
				const label = input.name.trim() || nameFromAddress(address);
				const newId = uniqueId(label);
				mutate((draft) => {
					draft.gateways.push({
						id: newId,
						name: label,
						address,
						state: "saved",
						email: config.email,
					});
				});
				switchLocal(newId);
				return { ok: true, id: newId };
			},
			async passkeyBegin(input: PasskeyHandoffRequest): Promise<DesktopHandoffStart> {
				if (config.kind !== "tauri") {
					throw new Error("desktop passkey sign-in is started from the desktop app");
				}
				const address = input.address.trim();
				const label = input.name.trim();
				record("passkey_handoff_begin", {
					address,
					...(label === "" ? {} : { label }),
				});
				await new Promise<void>((resolve) => {
					window.setTimeout(resolve, config.addDelayMs);
				});
				if (address === "") throw new Error(config.connectErrors.addressRequired);
				if (address.includes("unreachable")) {
					throw new Error(config.connectErrors.unreachable);
				}
				if (handoffConfig.beginError !== undefined) {
					throw new Error(handoffConfig.beginError);
				}
				const base = /^https?:\/\//i.test(address)
					? address.replace(/\/+$/, "")
					: `http://${address.replace(/\/+$/, "")}`;
				const id = "handoff-1";
				const url = `${base}/desktop/connect#${id}`;
				const expiresAt = handoffConfig.expiresAt ?? "2026-12-23T12:05:00Z";
				pendingHandoff = { id, request: { name: label, address } };
				handoffPolls = 0;
				record("open_url", { url });
				return { id, url, expiresAt };
			},
			async passkeyPoll(id: string): Promise<PasskeyHandoffPoll> {
				if (config.kind !== "tauri") {
					throw new Error("desktop passkey sign-in is started from the desktop app");
				}
				record("passkey_handoff_poll", { id });
				if (pendingHandoff === null || pendingHandoff.id !== id) {
					throw new Error("gateway: no desktop sign-in is waiting");
				}
				await new Promise<void>((resolve) => {
					window.setTimeout(resolve, config.addDelayMs);
				});
				if (handoffPolls < (handoffConfig.pendingPolls ?? 0)) {
					handoffPolls += 1;
					return {
						status: "pending",
						expiresAt: handoffConfig.expiresAt ?? "2026-12-23T12:05:00Z",
					};
				}
				const pending = pendingHandoff;
				pendingHandoff = null;
				const mode = handoffConfig.mode ?? "connected";
				if (mode === "error") {
					throw new Error(
						handoffConfig.error ??
							"this desktop sign-in expired or was cancelled: start again from the desktop app",
					);
				}
				if (mode === "cancelled") return { status: "cancelled" };
				const address = pending.request.address;
				const existing = store.gateways.find((gateway) => gateway.address === address);
				const name = pending.request.name || existing?.name || nameFromAddress(address);
				const gatewayId = existing?.id ?? uniqueId(name);
				const email = config.session.email || config.email || "marcelo@waisman.dev";
				const gateway: Gateway = {
					id: gatewayId,
					name,
					address,
					state: "connected",
					email,
				};
				const gateways: Gateway[] = store.gateways.map((entry) =>
					entry.id === gatewayId ? gateway : entry,
				);
				if (existing === undefined) gateways.push(gateway);
				applyTauriStore({ gateways, activeId: gatewayId }, true);
				sessionSetup = false;
				sessionSignedIn = true;
				sessionVerified = true;
				sessionEmail = email;
				return {
					status: "connected",
					gateway: {
						id: gatewayId,
						name,
						address,
						email,
						setup: false,
					},
				};
			},
			async passkeyCancel(id: string): Promise<void> {
				if (config.kind === "tauri") record("passkey_handoff_cancel", { id });
				if (pendingHandoff?.id === id) pendingHandoff = null;
			},
			async replaceToken(id: string, token: string): Promise<ConnectResult> {
				const value = token.trim();
				if (config.kind === "tauri") {
					record("replace_token", { id, token: value });
					await new Promise<void>((resolve) => {
						window.setTimeout(resolve, config.addDelayMs);
					});
					const target = store.gateways.find((gateway) => gateway.id === id);
					if (target === undefined) return { ok: false, error: "gateway: not found" };
					if (value === "") {
						return { ok: false, error: config.connectErrors.tokenRequired };
					}
					if (value.toLowerCase() === "wrong") {
						return { ok: false, error: config.connectErrors.badToken };
					}
					const state: GatewayState =
						id === store.activeId
							? "connected"
							: target.state === "offline" || target.state === "unauthorized"
								? "saved"
								: target.state;
					const gateways: Gateway[] = store.gateways.map((gateway) =>
						gateway.id === id
							? { ...gateway, state, email: gateway.email ?? config.email }
							: gateway,
					);
					applyTauriStore({ gateways, activeId: store.activeId }, true);
					return { ok: true, id };
				}
				if (value === "") {
					return { ok: false, error: "Token or setup code is required" };
				}
				await new Promise<void>((resolve) => {
					window.setTimeout(resolve, config.addDelayMs);
				});
				if (value.toLowerCase() === "wrong") {
					return {
						ok: false,
						error: "that is not this install's token or its setup code: read it again with acornd token",
					};
				}
				let found = false;
				mutate((draft) => {
					const gateway = draft.gateways.find((entry) => entry.id === id);
					if (gateway === undefined) return;
					found = true;
					gateway.state = draft.activeId === id ? "connected" : "saved";
					gateway.email = gateway.email ?? config.email;
				});
				return found ? { ok: true, id } : { ok: false, error: "gateway: not found" };
			},
			async update(id: string, patch: GatewayPatch): Promise<void> {
				if (config.kind === "tauri") {
					record("update_gateway", {
						id,
						...(patch.name === undefined ? {} : { name: patch.name }),
						...(patch.address === undefined ? {} : { address: patch.address }),
					});
					const error = config.updateErrors[id];
					if (error !== undefined) throw new Error(error);
					const target = store.gateways.find((gateway) => gateway.id === id);
					if (target === undefined) return;
					const name = patch.name ?? target.name;
					const address = patch.address ?? target.address;
					if (address !== target.address && id === store.activeId) {
						const pending: Gateway[] = store.gateways.map((gateway) =>
							gateway.id === id
								? { ...gateway, name, address, state: "connecting" }
								: gateway,
						);
						applyTauriStore({ gateways: pending, activeId: store.activeId }, true);
						await new Promise<void>((resolve) => {
							window.setTimeout(resolve, config.switchDelayMs);
						});
						const latest = store.gateways.find((gateway) => gateway.id === id);
						if (latest === undefined) return;
						const state = outcomeFor(latest, "connected");
						const gateways: Gateway[] = store.gateways.map((gateway) =>
							gateway.id === id
								? {
										...gateway,
										name,
										address,
										state,
										...(state === "connected"
											? { email: gateway.email ?? config.email }
											: {}),
									}
								: gateway,
						);
						applyTauriStore({ gateways, activeId: store.activeId }, true);
						return;
					}
					const gateways: Gateway[] = store.gateways.map((gateway) =>
						gateway.id === id ? { ...gateway, name, address } : gateway,
					);
					applyTauriStore({ gateways, activeId: store.activeId }, true);
					return;
				}
				record("gateways.update", id, { ...patch });
				mutate((draft) => {
					const gateway = draft.gateways.find((entry) => entry.id === id);
					if (gateway === undefined) return;
					if (patch.name !== undefined) gateway.name = patch.name;
					if (patch.address !== undefined) gateway.address = patch.address;
				});
			},
			async forget(id: string): Promise<void> {
				if (config.kind === "tauri") {
					record("forget_gateway", { id });
					const remaining = store.gateways.filter((gateway) => gateway.id !== id);
					if (remaining.length === 0) {
						applyTauriStore({ gateways: [], activeId: "" }, true);
						return;
					}
					if (store.activeId === id) {
						const next = remaining[0]!;
						const state = outcomeFor(next, "connected");
						const gateways: Gateway[] = remaining.map((gateway) =>
							gateway.id === next.id
								? {
										...gateway,
										state,
										...(state === "connected"
											? { email: gateway.email ?? config.email }
											: {}),
									}
								: gateway,
						);
						applyTauriStore({ gateways, activeId: next.id }, true);
					} else {
						applyTauriStore({ gateways: remaining, activeId: store.activeId }, true);
					}
					return;
				}
				record("gateways.forget", id);
				const remaining = store.gateways.filter((gateway) => gateway.id !== id);
				if (remaining.length === 0) {
					store = { gateways: [], activeId: "" };
					persist();
					notify();
					return;
				}
				const wasActive = store.activeId === id;
				const next = remaining[0]!;
				if (wasActive) {
					for (const gateway of remaining) {
						if (gateway.state === "connecting") gateway.state = "saved";
					}
					next.state = "saved";
					store = { gateways: remaining, activeId: next.id };
					persist();
					notify();
					switchLocal(next.id);
				} else {
					store = { gateways: remaining, activeId: store.activeId };
					persist();
					notify();
				}
			},
			requestNew(): void {
				if (config.kind === "preview") record("gateways.requestNew");
				try {
					window.localStorage.setItem(NEW_FLAG, "1");
				} catch {
					// The window still opens on the list if storage is blocked.
				}
			},
			hasNewRequest(): boolean {
				try {
					return window.localStorage.getItem(NEW_FLAG) === "1";
				} catch {
					return false;
				}
			},
			clearNewRequest(): void {
				try {
					window.localStorage.removeItem(NEW_FLAG);
				} catch {
					// Nothing to clear when storage is blocked.
				}
			},
		},
	};

	window.addEventListener(
		"storage",
		(event) => {
			if (event.key === ONBOARDING_EVENT_KEY) {
				if (event.newValue !== null) notifyOnboardingHandlers();
				return;
			}
			if (event.key === PROVIDER_STORAGE_KEY) {
				if (event.newValue !== null) refreshProviderDataFromStorage();
				return;
			}
			if (event.key !== STORAGE_KEY || event.newValue === null) return;
			const incoming = parseStore(event.newValue);
			if (incoming === null) return;
			if (config.kind === "preview" && incoming.gateways.length === 0) return;
			store = incoming;
			notify();
			if (config.kind === "tauri") {
				const active = store.gateways.find((gateway) => gateway.id === store.activeId);
				const info = infoFromGateway(active);
				for (const handler of [...gatewayChangedHandlers]) handler(info);
			}
		},
		{ signal: lifecycleAbort.signal },
	);

	const control: FakeGatewayControl = {
		calls,
		releaseGate(name: string): boolean {
			return releaseGateWaiters(name);
		},
		emitMenu(name: string): void {
			for (const handler of [...menuHandlers]) handler(name);
		},
		emitLifecycle(event: LifecycleEvent): void {
			for (const handler of [...lifecycleHandlers]) handler(clone(event));
		},
		emitBack(): void {
			for (const handler of [...backHandlers]) handler();
		},
		emitSessionLost(): void {
			sessionSignedIn = false;
			sessionVerified = false;
			sessionEmail = "";
			for (const handler of [...sessionLostHandlers]) handler();
		},
		setLayout(mode: LayoutMode): void {
			if (layout === mode) return;
			layout = mode;
			for (const handler of [...layoutHandlers]) handler(mode);
		},
		setInputCapabilities(next: Partial<InputCapabilities>): void {
			const normalized = normalizeInputCapabilities({ ...input, ...next }, input);
			if (
				normalized.touch === input.touch &&
				normalized.hover === input.hover &&
				normalized.pointer === input.pointer
			) {
				return;
			}
			input = normalized;
			for (const handler of [...inputHandlers]) handler(clone(input));
		},
	};
	(
		window as unknown as { __ACORND_TEST_GATEWAY__?: FakeGatewayControl }
	).__ACORND_TEST_GATEWAY__ = control;
	window.__ACORND_TEST_BRIDGE__ = bridge;
	return () => {
		lifecycleAbort.abort();
		clearProviderAuthTimers();
		for (const handles of runTimers.values()) {
			for (const handle of handles) window.clearTimeout(handle);
		}
		runTimers.clear();
		const currentControl = (
			window as unknown as { __ACORND_TEST_GATEWAY__?: FakeGatewayControl }
		).__ACORND_TEST_GATEWAY__;
		if (currentControl === control) {
			Reflect.deleteProperty(window, "__ACORND_TEST_GATEWAY__");
		}
		if (window.__ACORND_TEST_BRIDGE__ === bridge) {
			Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
		}
	};
}

export function createFakeGatewayConfig(options: FakeGatewayOptions = {}): FakeGatewayConfig {
	const kind = options.kind ?? "preview";
	const host: Host = options.capabilities?.host ?? options.host ?? "desktop";
	const capabilities = normalizeHostCapabilities({
		...defaultHostCapabilities(host),
		...(options.capabilities ?? {}),
		host,
	});
	const defaultInput = defaultInputCapabilities(host);
	const inputCapabilities = normalizeInputCapabilities(
		{
			...defaultInput,
			...(options.input ?? {}),
			...(options.inputCapabilities ?? {}),
		},
		defaultInput,
	);
	const layout: LayoutMode = options.layout ?? "wide";
	const gateways =
		options.gateways ?? (kind === "preview" || kind === "web" ? defaultGateways : []);
	const config: FakeGatewayConfig = {
		kind,
		capabilities,
		inputCapabilities,
		layout,
		gateways,
		activeId: options.activeId ?? gateways[0]?.id ?? "",
		savedGateway: options.savedGateway ?? null,
		email: options.email ?? "marcelo@waisman.dev",
		snapshot: options.snapshot ?? defaultSnapshot,
		snapshots: options.snapshots ?? {},
		outcomes: options.outcomes ?? {},
		switchDelayMs: options.switchDelayMs ?? 150,
		addDelayMs: options.addDelayMs ?? 80,
		checkDelayMs: options.checkDelayMs ?? 60,
		gates: options.gates ?? [],
		workspaceList: options.workspaceList ?? null,
		workspaceStates: options.workspaceStates ?? {},
		gatewayWorkspaceStates: options.gatewayWorkspaceStates ?? {},
		gatewayWorkspaceLists: options.gatewayWorkspaceLists ?? {},
		gatewayEntries: options.gatewayEntries ?? {},
		workspaceStatuses: options.workspaceStatuses ?? {},
		loadWorkspaceErrors: options.loadWorkspaceErrors ?? {},
		updateErrors: options.updateErrors ?? {},
		providerCatalog: options.providerCatalog ?? null,
		providerAllowlist: options.providerAllowlist ?? {},
		providerState: options.providerState ?? null,
		providerAuthScripts: options.providerAuthScripts ?? {},
		providerCatalogAfterRefresh: options.providerCatalogAfterRefresh ?? null,
		providerStateAfterRefresh: options.providerStateAfterRefresh ?? null,
		providerErrors: options.providerErrors ?? {},
		providerStartErrors: options.providerStartErrors ?? {},
		providerAuthDelayMs: options.providerAuthDelayMs ?? 10,
		sendScripts: options.sendScripts ?? {},
		abortScripts: options.abortScripts ?? {},
		conversationErrors: options.conversationErrors ?? {},
		sendErrors: options.sendErrors ?? {},
		abortErrors: options.abortErrors ?? {},
		uploadErrors: options.uploadErrors ?? {},
		withdrawErrors: options.withdrawErrors ?? {},
		entries: options.entries ?? {},
		windowSize: options.windowSize ?? 50,
		streamDelayMs: options.streamDelayMs ?? 5,
		streamEvents: options.streamEvents ?? {},
		commands: options.commands ?? [],
		secretErrors: options.secretErrors ?? {},
		connectErrors: {
			addressRequired: options.connectErrors?.addressRequired ?? "gateway: no address",
			tokenRequired: options.connectErrors?.tokenRequired ?? "gateway: no install token",
			unreachable: options.connectErrors?.unreachable ?? "No answer from this address",
			badToken:
				options.connectErrors?.badToken ??
				"that is not this install's token or its setup code: read it again with acornd token",
			badPassword:
				options.connectErrors?.badPassword ??
				"that email address and password do not match",
		},
		session: {
			setup: options.session?.setup ?? false,
			email: options.session?.email ?? options.email ?? "marcelo@waisman.dev",
			signedIn: options.session?.signedIn ?? false,
			setupCode: options.session?.setupCode ?? "K7QM-2XPD",
			claimed: options.session?.claimed ?? false,
			probeError: options.session?.probeError,
			...(options.session?.linkEmail === undefined
				? {}
				: { linkEmail: options.session.linkEmail }),
			...(options.session?.linkError === undefined
				? {}
				: { linkError: options.session.linkError }),
			...(options.session?.devices === undefined ? {} : { devices: options.session.devices }),
			...(options.session?.passkeys === undefined
				? {}
				: { passkeys: options.session.passkeys }),
			passkeysAvailable: options.session?.passkeysAvailable ?? kind !== "tauri",
			...(options.session?.password === undefined
				? {}
				: { password: options.session.password }),
			...(options.session?.stepUpRequired === undefined
				? {}
				: { stepUpRequired: options.session.stepUpRequired }),
			errors: { ...(options.session?.errors ?? {}) },
		},
		claimErrors: {
			wrongCode:
				options.claimErrors?.wrongCode ??
				"that is not this install's setup code: read it again with `acornd setup-code`",
			badEmail: options.claimErrors?.badEmail ?? "",
			alreadyClaimed:
				options.claimErrors?.alreadyClaimed ??
				"this install already has an owner: sign in instead of claiming it",
			unreachable:
				options.claimErrors?.unreachable ??
				options.connectErrors?.unreachable ??
				"No answer from this address",
		},
		remote: options.remote ?? {},
		overrides: { ...(options.overrides ?? {}) },
		slice8: resolveSlice8Config(options.slice8),
		handoff: options.handoff ?? {},
	};
	return config;
}
