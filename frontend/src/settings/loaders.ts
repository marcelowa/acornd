import { desktopBridge } from "../bridge";
import type {
	AgentsData,
	DefaultsState,
	PeopleAnswer,
	ProviderInfo,
	RemoteStatus,
	SecretsAnswer,
	SessionDevicesAnswer,
	UpdateStatus,
} from "../bridge";
import { parseRemoteStatus } from "../onboardingData";
import {
	parseInstallSettingsState,
	parseProviderAllowlist,
	parseProviderCatalog,
} from "../providerData";
import {
	parseAgentsData,
	parseDefaultsState,
	parsePeopleAnswer,
	parseSecretsAnswer,
	parseUpdateStatus,
} from "../slice8Data";
import type { InstallSettingsState } from "../providerData";
import { secretCount } from "./settingsData";
import type { SettingsCacheStore } from "./settingsCache";

export type SettingsPaneId =
	| "defaults"
	| "models"
	| "agents"
	| "secrets"
	| "people"
	| "account"
	| "devices"
	| "remote"
	| "updates";

export interface ProviderBase {
	providers: ProviderInfo[];
	allowlist: Record<string, string[]>;
	state: InstallSettingsState;
	defaultsState: DefaultsState;
}

export interface SecretsResource {
	secrets: SecretsAnswer;
	substitutes: boolean;
}

export interface PeopleBook {
	people: PeopleAnswer;
	catalog: ProviderInfo[];
}

export interface SettingsCounts {
	defaults?: string | undefined;
	models?: string | undefined;
	agents?: string | undefined;
	secrets?: string | undefined;
	people?: string | undefined;
	account?: string | undefined;
	devices?: string | undefined;
	remote?: string | undefined;
	updates?: string | undefined;
}

export interface CountsResource {
	counts: SettingsCounts;
	admin: boolean;
}

export const settingsKeys = {
	providers: (gatewayId: string | undefined, workspace: string): string =>
		`providers\u0000${gatewayId ?? ""}\u0000${workspace}`,
	agents: (gatewayId: string | undefined, workspace: string): string =>
		`agents\u0000${gatewayId ?? ""}\u0000${workspace}`,
	secrets: (gatewayId: string | undefined, workspace: string): string =>
		`secrets\u0000${gatewayId ?? ""}\u0000${workspace}`,
	people: (gatewayId: string | undefined, workspace: string): string =>
		`people\u0000${gatewayId ?? ""}\u0000${workspace}`,
	account: (gatewayId: string | undefined): string => `account\u0000${gatewayId ?? ""}`,
	devices: (gatewayId: string | undefined): string => `devices\u0000${gatewayId ?? ""}`,
	remote: (gatewayId: string | undefined): string => `remote\u0000${gatewayId ?? ""}`,
	updates: (gatewayId: string | undefined): string => `updates\u0000${gatewayId ?? ""}`,
	counts: (gatewayId: string | undefined, workspace: string): string =>
		`counts\u0000${gatewayId ?? ""}\u0000${workspace}`,
};

export async function loadProviders(workspace: string): Promise<ProviderBase> {
	const [catalogRaw, allowlistRaw, stateRaw] = await Promise.all([
		desktopBridge().providerCatalog(workspace),
		desktopBridge().providerAllowlist(),
		desktopBridge().loadWorkspace(workspace),
	]);
	return {
		providers: parseProviderCatalog(catalogRaw),
		allowlist: parseProviderAllowlist(allowlistRaw),
		state: parseInstallSettingsState(stateRaw),
		defaultsState: parseDefaultsState(stateRaw),
	};
}

export function loadAgents(workspace: string): Promise<AgentsData> {
	return desktopBridge().workspaceAgents(workspace);
}

export async function loadSecrets(workspace: string): Promise<SecretsResource> {
	const [secrets, listing] = await Promise.all([
		desktopBridge().listSecrets(workspace),
		desktopBridge()
			.workspaceListing()
			.catch(() => null),
	]);
	const entry = listing?.workspaces.find((item) => item.name === workspace);
	const engineName =
		(entry?.engine ?? "").trim() ||
		(listing?.engines.find((engine) => engine.default === true)?.name ?? "");
	const substitutes =
		listing?.engines.find((engine) => engine.name === engineName)?.substitutes === true;
	return { secrets, substitutes };
}

export async function loadPeople(workspace: string): Promise<PeopleBook> {
	const [people, catalogRaw] = await Promise.all([
		desktopBridge().listPeople(),
		desktopBridge().providerCatalog(workspace),
	]);
	return { people, catalog: parseProviderCatalog(catalogRaw) };
}

export function loadDevices(): Promise<SessionDevicesAnswer> {
	return desktopBridge().listSessions();
}

export function loadRemote(): Promise<RemoteStatus> {
	return desktopBridge().remoteStatus();
}

export function loadUpdates(): Promise<UpdateStatus> {
	return desktopBridge().updateStatus();
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export async function loadCounts(workspace: string): Promise<CountsResource> {
	const results = await Promise.allSettled([
		desktopBridge().providerCatalog(workspace),
		desktopBridge().providerAllowlist(),
		desktopBridge().loadWorkspace(workspace),
		desktopBridge().workspaceAgents(workspace),
		desktopBridge().listSecrets(workspace),
		desktopBridge().listPeople(),
		desktopBridge().remoteStatus(),
		desktopBridge().updateStatus(),
	]);
	const next: SettingsCounts = {};
	let admin = false;
	const [catalogRaw, allowRaw, stateRaw, agentsRaw, secretsRaw, peopleRaw, remoteRaw, updateRaw] =
		results;
	if (catalogRaw?.status === "fulfilled" && allowRaw?.status === "fulfilled") {
		const catalog = parseProviderCatalog(catalogRaw.value);
		const allow = parseProviderAllowlist(allowRaw.value);
		const allowed = catalog.reduce(
			(total, provider) => total + (allow[provider.id]?.length ?? 0),
			0,
		);
		if (allowed > 0) next.models = `${allowed} allowed`;
	}
	if (stateRaw?.status === "fulfilled") {
		const parsedDefaults = parseDefaultsState(stateRaw.value);
		const record =
			typeof stateRaw.value === "object" && stateRaw.value !== null
				? (stateRaw.value as Record<string, unknown>)
				: {};
		admin = parsedDefaults.admin || record.admin === true;
		const model =
			typeof record.defaultModel === "object" && record.defaultModel !== null
				? (record.defaultModel as Record<string, unknown>)
				: typeof record.installDefaults === "object" && record.installDefaults !== null
					? (() => {
							const install = record.installDefaults as Record<string, unknown>;
							return typeof install.model === "object" && install.model !== null
								? (install.model as Record<string, unknown>)
								: undefined;
						})()
					: undefined;
		const provider = model !== undefined ? textOf(model.provider) : undefined;
		const modelId = model !== undefined ? textOf(model.modelId) : undefined;
		if (provider !== undefined && modelId !== undefined) {
			next.defaults = `${provider} / ${modelId}`;
		}
	}
	if (agentsRaw?.status === "fulfilled") {
		const agents = parseAgentsData(agentsRaw.value);
		next.agents = String(agents.agents.length);
	}
	if (secretsRaw?.status === "fulfilled") {
		next.secrets = String(secretCount(parseSecretsAnswer(secretsRaw.value)));
	}
	if (peopleRaw?.status === "fulfilled") {
		next.people = String(parsePeopleAnswer(peopleRaw.value).people.length);
	}
	if (remoteRaw?.status === "fulfilled") {
		const remote = parseRemoteStatus(remoteRaw.value);
		next.remote = remote.configured ? "configured" : "not configured";
	}
	if (updateRaw?.status === "fulfilled") {
		const update = parseUpdateStatus(updateRaw.value);
		if (update.available === true) next.updates = "1 available";
	}
	return { counts: next, admin };
}

export interface PaneContext {
	gatewayId: string | undefined;
	workspace: string;
}

export function paneKey(pane: SettingsPaneId, context: PaneContext): string {
	switch (pane) {
		case "defaults":
		case "models":
			return settingsKeys.providers(context.gatewayId, context.workspace);
		case "agents":
			return settingsKeys.agents(context.gatewayId, context.workspace);
		case "secrets":
			return settingsKeys.secrets(context.gatewayId, context.workspace);
		case "people":
			return settingsKeys.people(context.gatewayId, context.workspace);
		case "account":
			return settingsKeys.account(context.gatewayId);
		case "devices":
			return settingsKeys.devices(context.gatewayId);
		case "remote":
			return settingsKeys.remote(context.gatewayId);
		case "updates":
			return settingsKeys.updates(context.gatewayId);
		default: {
			const unreachable: never = pane;
			return unreachable;
		}
	}
}

export function preloadPane(
	store: SettingsCacheStore,
	pane: SettingsPaneId,
	context: PaneContext,
): Promise<void> {
	const key = paneKey(pane, context);
	switch (pane) {
		case "defaults":
		case "models":
			return store.ensure(key, () => loadProviders(context.workspace));
		case "agents":
			return store.ensure(key, () => loadAgents(context.workspace));
		case "secrets":
			return store.ensure(key, () => loadSecrets(context.workspace));
		case "people":
			return store.ensure(key, () => loadPeople(context.workspace));
		case "account":
			return Promise.resolve();
		case "devices":
			return store.ensure(key, () => loadDevices());
		case "remote":
			return store.ensure(key, () => loadRemote());
		case "updates":
			return store.ensure(key, () => loadUpdates());
		default: {
			const unreachable: never = pane;
			return unreachable;
		}
	}
}

export function paneSnapshot(
	store: SettingsCacheStore,
	pane: SettingsPaneId,
	context: PaneContext,
): { ready: boolean; loading: boolean } {
	if (pane === "account") return { ready: true, loading: false };
	const snapshot = store.snapshot<unknown>(paneKey(pane, context));
	const ready = snapshot.hasData || snapshot.error !== null;
	return { ready, loading: snapshot.loading || (!ready && snapshot.error === null) };
}
