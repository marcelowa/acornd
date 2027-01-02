import type {
	AccountPasskeysAnswer,
	PasskeyCredentialOptions,
	SessionDevicesAnswer,
	SessionInfo,
	WireView,
} from "./wire";

export type {
	AccountPasskey,
	AccountPasskeysAnswer,
	PasskeyBeginAnswer,
	PasskeyCredentialOptions,
	SessionClient,
	SessionDevice,
	SessionDevicesAnswer,
	SessionInfo,
} from "./wire";

function errorRecord(error: unknown): Record<string, unknown> | null {
	if (typeof error === "object" && error !== null) {
		return error as Record<string, unknown>;
	}
	if (typeof error === "string" && error.trim().startsWith("{")) {
		try {
			const parsed: unknown = JSON.parse(error);
			if (typeof parsed === "object" && parsed !== null) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// A plain sentence that happens to start with a brace is not an encoded error.
		}
	}
	return null;
}

/**
 * A request refusal with the gateway's machine-readable code and HTTP status when it sent one.
 * Slice 6c intercepts code "step_up_required" with status 403 to open the verify dialog.
 */
export class BridgeError extends Error {
	readonly status: number | undefined;
	readonly code: string | undefined;

	constructor(
		message: string,
		options: { status?: number | undefined; code?: string | undefined } = {},
	) {
		super(message);
		this.name = "BridgeError";
		this.status = options.status;
		this.code = options.code;
	}
}

/** One code and sentence for a gateway that is unreachable or answered with an error page. */
export const GATEWAY_DOWN_CODE = "gateway_down";
export const GATEWAY_DOWN_MESSAGE = "the gateway is down";

export function isGatewayDownError(error: unknown): boolean {
	return errorCode(error) === GATEWAY_DOWN_CODE;
}

export function errorCode(error: unknown): string | undefined {
	if (error instanceof BridgeError) return error.code;
	const record = errorRecord(error);
	if (record === null) return undefined;
	if (typeof record.code === "string" && record.code !== "") return record.code;
	if (typeof record.error === "string" && record.error !== "") return record.error;
	return undefined;
}

export function errorStatus(error: unknown): number | undefined {
	if (error instanceof BridgeError) return error.status;
	const record = errorRecord(error);
	if (record === null) return undefined;
	return typeof record.status === "number" && Number.isFinite(record.status)
		? record.status
		: undefined;
}

export type WindowName = "settings" | "workspaces" | "runs" | "gateways" | "onboarding";

export type SupportBundleReceipt =
	| { kind: "shared"; path?: undefined }
	| { path: string; kind?: undefined };

export type RunFinishedOutcome = "finished" | "failed" | "action-required";

/** What a "needs a secret" notification may say: never a secret's name, value or hosts. */
export interface SecretNeededNotice {
	workspace: string;
	conversation: string;
	sessionTitle: string;
}

export interface RunFinishedNotice {
	workspace: string;
	conversation: string;
	sessionTitle: string;
	outcome: RunFinishedOutcome;
	durationSeconds?: number | undefined;
}

export type Host = "desktop" | "mobile" | "web";

export type LayoutMode = "wide" | "compact";

export type SecureStore =
	| "keychain"
	| "credential-manager"
	| "secret-service"
	| "android-keystore"
	| "cookie";

export interface HostCapabilities {
	host: Host;
	nativeWindows: boolean;
	multiGateway: boolean;
	shortcuts: boolean;
	tray: boolean;
	nativeFilePicker: boolean;
	shareSheet: boolean;
	push: boolean;
	backgroundStreams: boolean;
	secureStore: SecureStore;
}

export type PointerPrecision = "coarse" | "fine";

export interface InputCapabilities {
	touch: boolean;
	hover: boolean;
	pointer: PointerPrecision;
}

export type LifecycleEvent =
	| { kind: "foreground" }
	| { kind: "background" }
	| { kind: "resume" }
	| { kind: "network"; online: boolean }
	| { kind: "deep-link"; url: string };

export interface ShellSnapshot {
	version: string;
	view: WireView;
}

export type GatewayState = "connected" | "connecting" | "saved" | "offline" | "unauthorized";

export interface GatewayInfo {
	id: string;
	name: string;
	address: string;
	email: string;
	setup: boolean;
}

export interface Gateway {
	id: string;
	name: string;
	address: string;
	state: GatewayState;
	email?: string;
}

export interface GatewayStore {
	gateways: Gateway[];
	activeId: string;
}

export interface RemoteStep {
	name: string;
	created: boolean;
	moved?: boolean | undefined;
	detail?: string | undefined;
}

export interface RemoteStatus {
	configured: boolean;
	hostname?: string | undefined;
	zoneId?: string | undefined;
	accountId?: string | undefined;
	updated?: string | undefined;
	tunnelId?: string | undefined;
	tunnel?: string | undefined;
	tunnelDetail?: string | undefined;
	restartRequired?: boolean | undefined;
	steps?: RemoteStep[] | undefined;
}

export interface RemoteZone {
	name: string;
	id: string;
	accountId: string;
}

export interface RemotePreview {
	zones: RemoteZone[];
}

export interface RemoteEnableResult {
	restarting: boolean;
}

export interface DoorReport {
	ok: boolean;
	status: number;
	detail: string;
}

export interface ConnectInput {
	name: string;
	address: string;
	token: string;
	email?: string | undefined;
	password?: string | undefined;
}

export interface PasskeyHandoffRequest {
	name: string;
	address: string;
}

export interface DesktopHandoffStart {
	id: string;
	url: string;
	expiresAt: string;
}

export type DesktopHandoffStatus = "pending" | "approved" | "cancelled";

export interface DesktopHandoffInfo {
	label: string;
	status: DesktopHandoffStatus;
	expiresAt: string;
}

export interface DesktopHandoffDecision {
	status: DesktopHandoffStatus;
}

export type DesktopHandoffAction = "approve" | "cancel";

export type PasskeyHandoffPoll =
	| { status: "pending"; expiresAt: string }
	| { status: "cancelled" }
	| { status: "connected"; gateway: GatewayInfo };

export type ConnectResult = { ok: true; id: string } | { ok: false; error: string };

export interface GatewayPatch {
	name?: string;
	address?: string;
}

export interface EntryPage {
	entries: unknown[];
	next?: string;
	hasMore: boolean;
}

/** A slash command the server would expand; the interface only offers the list. */
export interface SlashCommand {
	name: string;
	description?: string | undefined;
	argumentHint?: string | undefined;
	source: string;
}

export interface SecretAnswerInput {
	value: string;
	description: string;
	hosts: string[];
	scope: "workspace" | "global";
	substitution: { headers: boolean; query: boolean; body: boolean };
	placeholder?: string | undefined;
	format?: string | undefined;
}

/** Confirms the removal card: the entry is the one the request names, so nothing else travels. */
export interface SecretRemoveInput {
	action: "remove";
}

export interface SecretAnswerResult {
	restartRequired?: boolean | undefined;
	restartKind?: "worker" | "sandbox" | "worker-sandbox" | undefined;
}

export interface DraftAttachment {
	id: string;
	name: string;
	size: number;
	mime: string;
}

export interface StoredDraft {
	text?: string | undefined;
	attachments?: DraftAttachment[] | undefined;
	updatedAt?: number | undefined;
}

export interface CompactPreview {
	conversationId: string;
	entries: number;
	turns: number;
}

export interface WorkspaceEngineInfo {
	name: string;
	default?: boolean | undefined;
	isolated: boolean;
	installed: boolean;
	version?: string | undefined;
	problem?: string | undefined;
}

export interface WorkspaceMember {
	email: string;
	role: string;
}

export interface WorkspaceEntry {
	name: string;
	path: string;
	title: string;
	personal: boolean;
	kind?: string | undefined;
	members?: WorkspaceMember[] | undefined;
	image?: string | undefined;
	network?: string | undefined;
	private?: boolean | undefined;
	keep_alive?: boolean | undefined;
	engine?: string | undefined;
	disable_vm_nesting?: boolean | undefined;
	disable_devices?: boolean | undefined;
	running: boolean;
	can_administer?: boolean | undefined;
	status?: string | undefined;
	stage?: string | undefined;
	error?: string | undefined;
}

export interface WorkspacesListing {
	workspacesDir: string;
	workspaces: WorkspaceEntry[];
	engines: WorkspaceEngineInfo[];
}

export interface WorkspaceSupportFile {
	name: string;
	size: number;
}

export interface WorkspaceSupportPreview {
	workspace: string;
	created: string;
	files: WorkspaceSupportFile[];
	redactions: string[];
	warnings: string[];
}

export interface RunRow {
	workspace: string;
	conversationId: string;
	title: string;
	running: boolean;
	updatedAt: number;
	tokens: number;
	cost: number;
	model?: string | undefined;
	thinking?: string | undefined;
	parent?: string | undefined;
}

export interface RunsAnswer {
	runs: RunRow[];
}

export interface SecretMeta {
	name: string;
	description: string;
	scope: string;
	workspace?: string | undefined;
	hosts?: string[] | undefined;
	substitution?: { headers: boolean; query: boolean; body: boolean } | undefined;
	placeholder?: string | undefined;
	format?: string | undefined;
	rotatedAt: string;
	overrides?: boolean | undefined;
	overridden?: boolean | undefined;
	source?: string | undefined;
	/** What forgetting this entry would restart; absent when nothing would. */
	restartKind?: "worker" | "sandbox" | "worker-sandbox" | undefined;
}

export interface SecretsAnswer {
	workspace?: { name: string; path: string } | undefined;
	global: SecretMeta[];
	own: SecretMeta[];
	effective: SecretMeta[];
	/** Set only when the gateway knows this workspace's engine has no secrets. */
	noSecrets?: boolean | undefined;
}

export interface SecretWrite {
	name: string;
	description?: string | undefined;
	value?: string | undefined;
	hosts?: string[] | undefined;
	substitution?:
		| { headers?: boolean | undefined; query?: boolean | undefined; body?: boolean | undefined }
		| undefined;
	placeholder?: string | undefined;
	format?: string | undefined;
}

export interface PersonLink {
	kind: "invite" | "reset" | string;
	expires: string;
}

export interface PersonPasskey {
	name?: string | undefined;
	created?: string | undefined;
}

export interface Person {
	email: string;
	name?: string | undefined;
	role: string;
	state: string;
	models?: string[] | undefined;
	can_create?: boolean | undefined;
	created?: string | undefined;
	last_seen?: string | undefined;
	has_password?: boolean | undefined;
	passkeys?: PersonPasskey[] | undefined;
	link?: PersonLink | undefined;
}

export interface PeopleAnswer {
	people: Person[];
}

export interface PersonLinkAnswer extends PeopleAnswer {
	url: string;
	code: string;
	expires: string;
}

export interface UpdateRunning {
	workspace: string;
	runs: number;
}

export interface UpdateRelease {
	tag: string;
	name: string;
	notes: string;
	publishedAt: string;
	prerelease: boolean;
	downloadSize: number;
	workerSize: number;
	relation: "running" | "newer" | "older" | "unknown";
}

export interface UpdateStatus {
	current?: string | undefined;
	latest?: string | undefined;
	notes?: string | undefined;
	channel?: string | undefined;
	autoCheck?: boolean | undefined;
	checking?: boolean | undefined;
	downloadSize?: number | undefined;
	workerSize?: number | undefined;
	available?: boolean | undefined;
	failed?: string | undefined;
	restartRequired?: boolean | undefined;
	backups?: unknown[] | undefined;
	runsActive?: boolean | undefined;
	runs?: UpdateRunning[] | undefined;
}

export interface AgentLayerTrace {
	layer: string;
	path: string;
	contributes?: unknown;
}

export interface AgentGuard {
	tool: string;
	arg: string;
	pattern?: string | undefined;
	outside?: boolean | undefined;
	reason: string;
}

export interface ResolvedAgentView {
	name: string;
	description?: string | undefined;
	source?: string | undefined;
	model?: string | undefined;
	thinking?: string | undefined;
	instructions?: string | undefined;
	skills: string[];
	allowTools?: string[] | undefined;
	denyTools?: string[] | undefined;
	guards?: AgentGuard[] | undefined;
	layers: AgentLayerTrace[];
}

export interface AgentSummaryView {
	name: string;
	description?: string | undefined;
	source: string;
	layer: string;
	resolved: ResolvedAgentView;
}

export interface AgentSkillSummary {
	name: string;
	description: string;
}

export interface AgentsData {
	defaults: AgentLayerTrace[];
	skills: AgentSkillSummary[];
	agents: AgentSummaryView[];
}

export interface DefaultModelBinding {
	provider: string;
	modelId: string;
	thinkingLevel?: string | undefined;
}

export interface DefaultsScope {
	model?: DefaultModelBinding | undefined;
	thinking?: string | undefined;
	agent?: string | undefined;
}

export interface DefaultsOrigins {
	model?: string | undefined;
	thinking?: string | undefined;
	agent?: string | undefined;
}

export interface DefaultsAgentOption {
	name: string;
	description?: string | undefined;
	source?: string | undefined;
	layer?: string | undefined;
}

export interface DefaultsSkillOption {
	name: string;
	description: string;
}

export interface DefaultsState {
	workspaceDefaults: DefaultsScope;
	installDefaults: DefaultsScope;
	defaultModel?: DefaultModelBinding | undefined;
	defaultThinking: string;
	defaultAgent: string;
	origins: DefaultsOrigins;
	defaults: AgentLayerTrace[];
	agents: DefaultsAgentOption[];
	skills: DefaultsSkillOption[];
	admin: boolean;
	role?: string | undefined;
	canMakeRoom?: boolean | undefined;
}

export interface ApplyUpdateOptions {
	tag?: string | undefined;
	drain?: "wait" | "stop" | undefined;
	cleanVMs?: boolean | undefined;
}

export interface UpdateSettingsInput {
	channel?: string | undefined;
	autoCheck?: boolean | undefined;
}

/** A per-conversation pin write: an empty string clears a pin; null or absent leaves it alone. */
export interface ConversationAgentChange {
	provider?: string | null | undefined;
	modelId?: string | null | undefined;
	thinkingLevel?: string | null | undefined;
	definition?: string | null | undefined;
}

export type GatewayEventKind = "state" | "frame" | "ping" | "secret" | "error" | "closed";

export type ProviderAuthType = "api_key" | "oauth";

export interface ProviderModel {
	id: string;
	name: string;
	contextWindow?: number | undefined;
	thinkingLevels?: string[] | undefined;
}

export interface ProviderInfo {
	id: string;
	name: string;
	authenticated: boolean;
	source?: string | undefined;
	authType?: ProviderAuthType | undefined;
	authTypes: ProviderAuthType[];
	models: ProviderModel[];
}

export interface ProviderAuthOption {
	id: string;
	label: string;
	description?: string | undefined;
}

export interface ProviderAuthLink {
	url: string;
	label?: string | undefined;
}

export type ProviderAuthEvent =
	| {
			kind: "prompt";
			promptId: string;
			promptType: "text" | "secret" | "select" | "manual_code";
			message: string;
			placeholder?: string | undefined;
			options?: ProviderAuthOption[] | undefined;
	  }
	| {
			kind: "info";
			message: string;
			links?: ProviderAuthLink[] | undefined;
	  }
	| { kind: "auth_url"; url: string; instructions?: string | undefined }
	| {
			kind: "device_code";
			userCode: string;
			verificationUri: string;
			intervalSeconds?: number | undefined;
			expiresInSeconds?: number | undefined;
	  }
	| { kind: "progress"; message: string }
	| { kind: "prompt_cancelled"; promptId: string }
	| { kind: "done"; providerId: string }
	| { kind: "error"; message: string };

export type ProviderAuthPayload =
	| { kind: "auth"; workspace: string; authId: string; event: ProviderAuthEvent }
	| { kind: "error"; workspace: string; message: string };

export interface GatewayEvent {
	kind: GatewayEventKind;
	workspace: string;
	conversation: string;
	data: unknown;
}

export interface GatewayBridge {
	read(): GatewayStore;
	subscribe(listener: () => void): () => void;
	switch(id: string): Promise<void>;
	check(id: string): Promise<GatewayState>;
	add(input: ConnectInput): Promise<ConnectResult>;
	replaceToken(id: string, token: string): Promise<ConnectResult>;
	update(id: string, patch: GatewayPatch): Promise<void>;
	forget(id: string): Promise<void>;
	requestNew(): void;
	hasNewRequest(): boolean;
	clearNewRequest(): void;
	passkeyBegin(input: PasskeyHandoffRequest): Promise<DesktopHandoffStart>;
	passkeyPoll(id: string): Promise<PasskeyHandoffPoll>;
	passkeyCancel(id: string): Promise<void>;
	/** Only in a mobile app that keeps the gateway list itself (ADR 0048): show that list. */
	openList?(): Promise<void>;
}

/**
 * One seam for everything the view asks of the shell. In Tauri this is invoke/listen; in a
 * browser preview it is the recorded fixture and local gateway store; in journeys the test
 * installs a deterministic fake before the app boots.
 */
export interface AppBridge {
	readonly kind: "preview" | "tauri" | "web";
	initialize(): Promise<void>;
	snapshot(): Promise<ShellSnapshot>;
	capabilities(): Promise<HostCapabilities>;
	inputCapabilities(): Promise<InputCapabilities>;
	onInputCapabilitiesChange(handler: (input: InputCapabilities) => void): () => void;
	layoutMode(): LayoutMode;
	onLayoutChange(handler: (mode: LayoutMode) => void): () => void;
	onLifecycle(handler: (event: LifecycleEvent) => void): Promise<() => void>;
	onBack(handler: () => void): Promise<() => void>;
	notifyRunFinished(run: RunFinishedNotice): Promise<void>;
	notifySecretNeeded(notice: SecretNeededNotice): Promise<void>;
	openWindow(name: WindowName): Promise<void>;
	currentWindowLabel(): Promise<string | null>;
	onMenuEvent(handler: (name: string) => void): Promise<() => void>;
	onGatewayChanged(handler: (info: GatewayInfo | null) => void): Promise<() => void>;
	probeGateway(address: string): Promise<SessionInfo>;
	passkeysAvailable(): Promise<boolean>;
	desktopHandoffInfo(requestId: string): Promise<DesktopHandoffInfo>;
	desktopHandoffDecision(
		requestId: string,
		decision: DesktopHandoffAction,
	): Promise<DesktopHandoffDecision>;
	claimGateway(
		address: string,
		code: string,
		email: string,
		name: string,
		password: string,
	): Promise<GatewayInfo>;
	claimGatewayPasskey(
		address: string,
		code: string,
		email: string,
		name: string,
		options?: PasskeyCredentialOptions,
	): Promise<GatewayInfo>;
	signIn(secret: string): Promise<SessionInfo>;
	signInPassword(email: string, password: string): Promise<SessionInfo>;
	signInPasskey(): Promise<SessionInfo>;
	signInToken(secret: string): Promise<SessionInfo>;
	verifySession(password: string): Promise<SessionInfo>;
	verifySessionPasskey(): Promise<SessionInfo>;
	listSessions(): Promise<SessionDevicesAnswer>;
	revokeSession(id: string): Promise<SessionDevicesAnswer>;
	signOutAll(): Promise<SessionInfo>;
	changePassword(password: string): Promise<SessionInfo>;
	redeemLink(token: string, password: string): Promise<SessionInfo>;
	redeemLinkPasskey(token: string, options?: PasskeyCredentialOptions): Promise<SessionInfo>;
	listPasskeys(): Promise<AccountPasskeysAnswer>;
	addPasskey(passkeyName?: string): Promise<AccountPasskeysAnswer>;
	renamePasskey(id: string, name: string): Promise<AccountPasskeysAnswer>;
	removePasskey(id: string): Promise<AccountPasskeysAnswer>;
	signOut(): Promise<SessionInfo>;
	onSessionLost(handler: () => void): Promise<() => void>;
	remoteStatus(): Promise<RemoteStatus>;
	remotePreview(token: string): Promise<RemotePreview>;
	remoteApply(hostname: string, zone: string, token: string): Promise<RemoteStatus>;
	remoteEnable(): Promise<RemoteEnableResult>;
	remoteCheck(): Promise<DoorReport>;
	onboardingDone(): Promise<void>;
	closeWindow(): Promise<void>;
	onOnboardingFinished(handler: () => void): Promise<() => void>;
	listWorkspaces(): Promise<unknown>;
	loadWorkspaceStatus(workspace: string): Promise<unknown>;
	loadWorkspace(workspace: string): Promise<unknown>;
	loadEntries(
		workspace: string,
		conversation: string,
		before: string | undefined,
		limit: number,
	): Promise<EntryPage>;
	subscribeGateway(
		workspace: string,
		conversation: string,
		lazy: boolean,
		handler: (event: GatewayEvent) => void,
	): Promise<() => Promise<void> | void>;
	createConversation(workspace: string): Promise<unknown>;
	selectConversation(workspace: string, conversation: string): Promise<unknown>;
	sendMessage(
		workspace: string,
		conversation: string,
		text: string,
		whenBusy?: "followUp" | "steer" | null,
		attachments?: string[],
	): Promise<unknown>;
	uploadAttachment(
		workspace: string,
		name: string,
		mime: string,
		bytes: number[],
	): Promise<DraftAttachment>;
	uploadAttachmentFile(workspace: string, file: File): Promise<DraftAttachment>;
	withdrawSubmission(
		workspace: string,
		conversation: string,
		submissionId: string,
	): Promise<unknown>;
	abortConversation(workspace: string, conversation: string): Promise<unknown>;
	renameConversation(workspace: string, conversation: string, title: string): Promise<unknown>;
	hideConversation(workspace: string, conversation: string, hidden: boolean): Promise<unknown>;
	forkConversation(workspace: string, conversation: string, at: string): Promise<unknown>;
	compactConversation(workspace: string, conversation: string): Promise<unknown>;
	compactPreview(workspace: string, conversation: string): Promise<unknown>;
	saveDraft(
		workspace: string,
		conversation: string,
		text: string,
		attachments: DraftAttachment[],
		keepalive?: boolean,
	): Promise<unknown>;
	fetchCommands(workspace: string): Promise<SlashCommand[]>;
	answerSecretRequest(
		workspace: string,
		conversation: string,
		requestId: string,
		input: SecretAnswerInput | SecretRemoveInput,
	): Promise<SecretAnswerResult>;
	cancelSecretRequest(workspace: string, conversation: string, requestId: string): Promise<void>;
	setConversationAgent(
		workspace: string,
		conversation: string,
		change: ConversationAgentChange,
	): Promise<unknown>;
	providerCatalog(workspace: string): Promise<unknown>;
	providerAllowlist(): Promise<unknown>;
	setProviderAllowlist(provider: string, models: string[]): Promise<unknown>;
	startProviderLogin(
		workspace: string,
		providerId: string,
		authType: ProviderAuthType,
	): Promise<string>;
	logoutProvider(workspace: string, providerId: string): Promise<unknown>;
	refreshProviders(workspace: string): Promise<unknown>;
	answerProviderAuth(
		workspace: string,
		authId: string,
		promptId: string,
		value: string,
		cancelled: boolean,
	): Promise<unknown>;
	cancelProviderAuth(workspace: string, authId: string): Promise<unknown>;
	subscribeProviderAuth(
		workspace: string,
		handler: (payload: ProviderAuthPayload) => void,
	): Promise<() => Promise<void> | void>;
	openUrl(url: string): Promise<void>;
	setInstallDefaultModel(provider: string, modelId: string): Promise<unknown>;
	setInstallDefaultThinking(level: string): Promise<unknown>;
	setInstallDefaultAgent(definition: string): Promise<unknown>;
	createWorkspace(body: unknown): Promise<WorkspacesListing>;
	updateWorkspace(workspace: string, patch: unknown): Promise<WorkspacesListing>;
	removeWorkspace(workspace: string): Promise<WorkspacesListing>;
	addWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing>;
	removeWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing>;
	workspaceSupportPreview(workspace: string): Promise<WorkspaceSupportPreview>;
	downloadWorkspaceSupport(workspace: string): Promise<SupportBundleReceipt>;
	workspaceListing(): Promise<WorkspacesListing>;
	listRuns(): Promise<RunsAnswer>;
	setWorkspaceDefaultModel(
		workspace: string,
		provider: string,
		modelId: string,
	): Promise<DefaultsState>;
	setWorkspaceDefaultThinking(workspace: string, level: string): Promise<DefaultsState>;
	setWorkspaceDefaultAgent(workspace: string, definition: string): Promise<DefaultsState>;
	workspaceAgents(workspace: string): Promise<AgentsData>;
	reloadAgents(workspace: string): Promise<DefaultsState>;
	listSecrets(workspace: string): Promise<SecretsAnswer>;
	putSecret(workspace: string, scope: string, body: SecretWrite): Promise<unknown>;
	rotateSecret(workspace: string, scope: string, name: string, value: string): Promise<unknown>;
	deleteSecret(workspace: string, scope: string, name: string): Promise<unknown>;
	listPeople(): Promise<PeopleAnswer>;
	addPerson(body: unknown): Promise<PersonLinkAnswer>;
	createInviteLink(email: string): Promise<PersonLinkAnswer>;
	createResetLink(email: string): Promise<PersonLinkAnswer>;
	revokePersonSessions(email: string): Promise<PeopleAnswer>;
	revokePerson(email: string): Promise<PeopleAnswer>;
	restorePerson(email: string): Promise<PeopleAnswer>;
	setPersonModels(email: string, models: string[]): Promise<PeopleAnswer>;
	setPersonCanCreate(email: string, canCreate: boolean): Promise<PeopleAnswer>;
	updateStatus(): Promise<UpdateStatus>;
	updateReleases(includePrerelease: boolean, limit?: number): Promise<UpdateRelease[]>;
	updateRelease(tag: string): Promise<UpdateRelease>;
	updateNotes(tags: string[]): Promise<Record<string, string>>;
	checkUpdate(): Promise<UpdateStatus>;
	applyUpdate(options?: ApplyUpdateOptions): Promise<UpdateStatus>;
	restartUpdate(): Promise<unknown>;
	rollbackUpdate(): Promise<UpdateStatus>;
	setUpdateSettings(settings: UpdateSettingsInput): Promise<UpdateStatus>;
	gateways: GatewayBridge;
}

/** Temporary name for the contract during the multi-platform migration (P1). */
export type DesktopBridge = AppBridge;

declare global {
	interface Window {
		__ACORND_TEST_BRIDGE__?: AppBridge;
	}
}
