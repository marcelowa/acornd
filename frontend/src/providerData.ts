import type {
	ProviderAuthEvent,
	ProviderAuthPayload,
	ProviderAuthType,
	ProviderInfo,
	ProviderModel,
} from "./bridge";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanOf(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function isAuthType(value: unknown): value is ProviderAuthType {
	return value === "api_key" || value === "oauth";
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const strings: string[] = [];
	for (const item of value) {
		if (typeof item === "string") strings.push(item);
	}
	return strings;
}

function parseModel(raw: unknown): ProviderModel | undefined {
	if (!isRecord(raw)) return undefined;
	const id = textOf(raw.id);
	if (id === undefined || id === "") return undefined;
	const levels =
		Array.isArray(raw.thinkingLevels) && raw.thinkingLevels.length > 0
			? stringList(raw.thinkingLevels)
			: undefined;
	return {
		id,
		name: textOf(raw.name) ?? id,
		contextWindow: numberOf(raw.contextWindow),
		thinkingLevels: levels,
	};
}

function parseProvider(raw: unknown): ProviderInfo | undefined {
	if (!isRecord(raw)) return undefined;
	const id = textOf(raw.id);
	if (id === undefined || id === "") return undefined;
	const authType = isAuthType(raw.authType) ? raw.authType : undefined;
	const authTypes: ProviderAuthType[] = [];
	if (Array.isArray(raw.authTypes)) {
		for (const item of raw.authTypes) {
			if (isAuthType(item) && !authTypes.includes(item)) authTypes.push(item);
		}
	}
	const models: ProviderModel[] = [];
	if (Array.isArray(raw.models)) {
		for (const item of raw.models) {
			const model = parseModel(item);
			if (model !== undefined) models.push(model);
		}
	}
	return {
		id,
		name: textOf(raw.name) ?? id,
		authenticated: booleanOf(raw.authenticated) ?? false,
		source: textOf(raw.source),
		authType,
		authTypes,
		models,
	};
}

export function parseProviderCatalog(raw: unknown): ProviderInfo[] {
	const record = isRecord(raw) ? raw : Array.isArray(raw) ? { providers: raw } : {};
	const rawProviders = Array.isArray(record.providers) ? record.providers : [];
	const providers: ProviderInfo[] = [];
	const seen = new Set<string>();
	for (const item of rawProviders) {
		const parsed = parseProvider(item);
		if (parsed === undefined || seen.has(parsed.id)) continue;
		seen.add(parsed.id);
		providers.push(parsed);
	}
	return providers;
}

export function parseProviderAllowlist(raw: unknown): Record<string, string[]> {
	const record = isRecord(raw) ? raw : {};
	const rawProviders = isRecord(record.providers) ? record.providers : record;
	const allowlist: Record<string, string[]> = {};
	for (const [provider, models] of Object.entries(rawProviders)) {
		if (!Array.isArray(models)) continue;
		const ids = stringList(models);
		if (ids.length > 0) allowlist[provider] = ids;
	}
	return allowlist;
}

export interface BindingView {
	provider: string;
	modelId: string;
	thinkingLevel?: string | undefined;
}

export interface ScopeDefaultsView {
	model?: BindingView | undefined;
	thinking?: string | undefined;
	agent?: string | undefined;
}

export interface AgentOption {
	name: string;
	description?: string | undefined;
	source?: string | undefined;
	layer?: string | undefined;
}

export interface InstallSettingsState {
	installDefaults: ScopeDefaultsView;
	workspaceDefaults: ScopeDefaultsView;
	defaultModel?: BindingView | undefined;
	defaultThinking: string;
	defaultAgent: string;
	agents: AgentOption[];
	admin: boolean;
}

function parseBinding(raw: unknown): BindingView | undefined {
	if (!isRecord(raw)) return undefined;
	const provider = textOf(raw.provider);
	const modelId = textOf(raw.modelId);
	if (provider === undefined || provider === "" || modelId === undefined || modelId === "") {
		return undefined;
	}
	return {
		provider,
		modelId,
		thinkingLevel: textOf(raw.thinkingLevel),
	};
}

function parseScopeDefaults(raw: unknown): ScopeDefaultsView {
	const record = isRecord(raw) ? raw : {};
	return {
		model: parseBinding(record.model),
		thinking: textOf(record.thinking),
		agent: textOf(record.agent),
	};
}

function parseAgent(raw: unknown): AgentOption | undefined {
	if (!isRecord(raw)) return undefined;
	const name = textOf(raw.name);
	if (name === undefined || name === "") return undefined;
	return {
		name,
		description: textOf(raw.description),
		source: textOf(raw.source),
		layer: textOf(raw.layer),
	};
}

export function parseInstallSettingsState(raw: unknown): InstallSettingsState {
	const record = isRecord(raw) ? raw : {};
	const agents: AgentOption[] = [];
	if (Array.isArray(record.agents)) {
		for (const item of record.agents) {
			const agent = parseAgent(item);
			if (agent !== undefined) agents.push(agent);
		}
	}
	return {
		installDefaults: parseScopeDefaults(record.installDefaults),
		workspaceDefaults: parseScopeDefaults(record.workspaceDefaults),
		defaultModel: parseBinding(record.defaultModel),
		defaultThinking: textOf(record.defaultThinking) ?? "",
		defaultAgent: textOf(record.defaultAgent) ?? "",
		agents,
		admin: booleanOf(record.admin) ?? false,
	};
}

export function allowedModelsFor(
	allowlist: Record<string, string[]>,
	providerId: string,
): string[] {
	return allowlist[providerId] ?? [];
}

/** The provider's allowed models with one switched, kept in catalog order. */
export function toggledModels(
	provider: ProviderInfo,
	allowlist: Record<string, string[]>,
	modelId: string,
): string[] {
	const allowed = new Set(allowedModelsFor(allowlist, provider.id));
	if (allowed.has(modelId)) allowed.delete(modelId);
	else allowed.add(modelId);
	return provider.models.filter((model) => allowed.has(model.id)).map((model) => model.id);
}

export interface AllowedModelChoice {
	provider: ProviderInfo;
	model: ProviderModel;
}

export function allowedModelChoices(
	providers: ProviderInfo[],
	allowlist: Record<string, string[]>,
): AllowedModelChoice[] {
	const choices: AllowedModelChoice[] = [];
	for (const provider of providers) {
		const allowed = new Set(allowedModelsFor(allowlist, provider.id));
		if (allowed.size === 0) continue;
		for (const model of provider.models) {
			if (allowed.has(model.id)) choices.push({ provider, model });
		}
	}
	return choices;
}

export function allowlistCounts(
	providers: ProviderInfo[],
	allowlist: Record<string, string[]>,
): { models: number; providers: number } {
	const choices = allowedModelChoices(providers, allowlist);
	return {
		models: choices.length,
		providers: new Set(choices.map((choice) => choice.provider.id)).size,
	};
}

export function countAllowedModels(
	provider: ProviderInfo,
	allowlist: Record<string, string[]>,
): number {
	const allowed = new Set(allowedModelsFor(allowlist, provider.id));
	let count = 0;
	for (const model of provider.models) {
		if (allowed.has(model.id)) count += 1;
	}
	return count;
}

export function formatContextWindow(value: number | undefined): string {
	if (value === undefined) return "—";
	if (value >= 1_000_000) {
		const millions = value / 1_000_000;
		return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}m`;
	}
	if (value >= 1_000) {
		const thousands = value / 1_000;
		return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}k`;
	}
	return String(value);
}

export function providerStatusText(provider: ProviderInfo): string {
	if (!provider.authenticated) return "not connected";
	if (provider.authType === "oauth") return "signed in · oauth";
	if (provider.authType === "api_key") return "key on file · api_key";
	return "connected";
}

export function methodLabel(method: ProviderAuthType): string {
	return method === "oauth" ? "Sign in" : "API key";
}

export function providerConnectLabel(provider: ProviderInfo): string {
	const oauth = provider.authTypes.includes("oauth");
	const key = provider.authTypes.includes("api_key");
	if (oauth && !key) return "Sign in";
	if (key && !oauth) return "Add key";
	return "Connect";
}

export type AuthNotice = Extract<ProviderAuthEvent, { kind: "info" | "auth_url" | "device_code" }>;
export type AuthPrompt = Extract<ProviderAuthEvent, { kind: "prompt" }>;

export interface AuthFlow {
	authId: string;
	provider: ProviderInfo;
	method: ProviderAuthType;
	notices: AuthNotice[];
	progress?: string | undefined;
	prompt?: AuthPrompt | undefined;
	answering: boolean;
	answered: boolean;
	outcome?: { ok: true } | { ok: false; message: string } | undefined;
}

export function authFlowStarted(
	authId: string,
	provider: ProviderInfo,
	method: ProviderAuthType,
	events: readonly ProviderAuthEvent[],
): AuthFlow {
	const base: AuthFlow = {
		authId,
		provider,
		method,
		notices: [],
		answering: false,
		answered: false,
	};
	return events.reduce(foldAuthEvent, base);
}

export function foldAuthEvent(flow: AuthFlow, event: ProviderAuthEvent): AuthFlow {
	switch (event.kind) {
		case "prompt":
			return { ...flow, prompt: event, answering: false };
		case "done":
			return { ...flow, prompt: undefined, answering: false, outcome: { ok: true } };
		case "error":
			return {
				...flow,
				prompt: undefined,
				answering: false,
				outcome: { ok: false, message: event.message },
			};
		case "progress":
			return { ...flow, progress: event.message, answering: false };
		case "prompt_cancelled":
			return flow.prompt?.promptId === event.promptId
				? { ...flow, prompt: undefined, answering: false, answered: true }
				: flow;
		case "info":
		case "auth_url":
		case "device_code":
			return { ...flow, notices: withNotice(flow.notices, event), answering: false };
	}
}

function withNotice(notices: AuthNotice[], event: AuthNotice): AuthNotice[] {
	if (event.kind === "auth_url" || event.kind === "device_code") {
		return [...notices.filter((notice) => notice.kind !== event.kind), event];
	}
	if (notices.some((notice) => notice.kind === "info" && notice.message === event.message)) {
		return notices;
	}
	return [...notices, event];
}

export function authFlowAnswered(flow: AuthFlow, promptId: string): AuthFlow {
	return {
		...flow,
		...(flow.prompt?.promptId === promptId ? { prompt: undefined } : {}),
		answering: false,
		answered: true,
	};
}

export function authFlowAnswerFailed(flow: AuthFlow, promptId: string): AuthFlow {
	return {
		...flow,
		...(flow.prompt?.promptId === promptId ? { answering: false } : {}),
	};
}

export type AuthWaiting = Map<string, ProviderAuthEvent[]>;

const WAITING_FLOWS = 8;
const WAITING_EVENTS = 32;

export function rememberAuthEvent(
	waiting: AuthWaiting,
	authId: string,
	event: ProviderAuthEvent,
): void {
	const events = waiting.get(authId) ?? [];
	events.push(event);
	if (events.length > WAITING_EVENTS) events.splice(0, events.length - WAITING_EVENTS);
	waiting.delete(authId);
	waiting.set(authId, events);
	while (waiting.size > WAITING_FLOWS) {
		const oldest = waiting.keys().next().value;
		if (oldest === undefined) break;
		waiting.delete(oldest);
	}
}

export function takeAuthEvents(waiting: AuthWaiting, authId: string): ProviderAuthEvent[] {
	const events = waiting.get(authId) ?? [];
	waiting.delete(authId);
	return events;
}

export function parseProviderAuthEvent(raw: unknown): ProviderAuthEvent | null {
	if (!isRecord(raw)) return null;
	const kind = textOf(raw.kind);
	if (kind === undefined) return null;
	switch (kind) {
		case "prompt": {
			const promptId = textOf(raw.promptId);
			const message = textOf(raw.message);
			const promptType = textOf(raw.promptType);
			if (
				promptId === undefined ||
				message === undefined ||
				(promptType !== "text" &&
					promptType !== "secret" &&
					promptType !== "select" &&
					promptType !== "manual_code")
			) {
				return null;
			}
			const options = Array.isArray(raw.options)
				? raw.options
						.filter((item): item is Record<string, unknown> => isRecord(item))
						.map((item) => ({
							id: textOf(item.id) ?? "",
							label: textOf(item.label) ?? "",
							description: textOf(item.description),
						}))
						.filter((item) => item.id !== "" && item.label !== "")
				: undefined;
			return {
				kind: "prompt",
				promptId,
				promptType,
				message,
				placeholder: textOf(raw.placeholder),
				options,
			};
		}
		case "info": {
			const message = textOf(raw.message);
			if (message === undefined) return null;
			const links = Array.isArray(raw.links)
				? raw.links
						.filter((item): item is Record<string, unknown> => isRecord(item))
						.map((item) => ({
							url: textOf(item.url) ?? "",
							label: textOf(item.label),
						}))
						.filter((item) => item.url !== "")
				: undefined;
			return { kind: "info", message, links };
		}
		case "auth_url": {
			const url = textOf(raw.url);
			if (url === undefined) return null;
			return { kind: "auth_url", url, instructions: textOf(raw.instructions) };
		}
		case "device_code": {
			const userCode = textOf(raw.userCode);
			const verificationUri = textOf(raw.verificationUri);
			if (userCode === undefined || verificationUri === undefined) return null;
			return {
				kind: "device_code",
				userCode,
				verificationUri,
				intervalSeconds: numberOf(raw.intervalSeconds),
				expiresInSeconds: numberOf(raw.expiresInSeconds),
			};
		}
		case "progress": {
			const message = textOf(raw.message);
			return message === undefined ? null : { kind: "progress", message };
		}
		case "prompt_cancelled": {
			const promptId = textOf(raw.promptId);
			return promptId === undefined ? null : { kind: "prompt_cancelled", promptId };
		}
		case "done": {
			const providerId = textOf(raw.providerId) ?? "";
			return { kind: "done", providerId };
		}
		case "error": {
			const message = textOf(raw.message);
			return message === undefined ? null : { kind: "error", message };
		}
		default:
			return null;
	}
}

export function normalizeProviderAuthPayload(raw: unknown): ProviderAuthPayload | null {
	if (!isRecord(raw)) return null;
	const workspace = textOf(raw.workspace);
	if (workspace === undefined) return null;
	if (raw.kind === "error") {
		const message = textOf(raw.message);
		if (message === undefined) return null;
		return { kind: "error", workspace, message };
	}
	if (raw.kind !== "auth") return null;
	const authId = textOf(raw.authId);
	const event = parseProviderAuthEvent(raw.event);
	if (authId === undefined || authId === "" || event === null) return null;
	return { kind: "auth", workspace, authId, event };
}
