import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type {
	CompactPreview,
	ConversationAgentChange,
	GatewayEvent,
	ProviderInfo,
	SecretAnswerInput,
	SecretRemoveInput,
	SlashCommand,
	WorkspaceEngineInfo,
} from "./bridge";
import { deriveInspector, type InspectorData } from "./inspector/inspectorData";
import { parseProviderCatalog } from "./providerData";
import { ambientState, type AmbientState } from "./ambient";
import { MAX_ATTACHMENT_BYTES, refuseAttachments } from "./lib/attachments";
import { formatContext, formatMoved } from "./lib/format";
import { parseUpdateSummary, type UpdateSummaryView } from "./updatesData";
import { shownDraft, type Draft, type StoredDraft } from "./draft";
import type { AgentOption } from "./providerData";
import {
	parseSecretEvent,
	pendingUserEntry,
	prunePendingEntries,
	toTranscript,
	type EntryView,
	type PendingUserRecord,
	type WireContentBlock,
	type WireEntry,
	type WireInboxItem,
	type WireLiveTool,
	type WireMessage,
	type WireSecretEvent,
	type WireSender,
	type WireUsage,
	type WireUsageState,
	type WireView,
} from "./wire";
import { readActiveWorkspace, rememberActiveWorkspace } from "./workspaceScope";
import {
	readStoredSession,
	readStoredWorkspaceForGateway,
	rememberSession,
	rememberWorkspaceForGateway,
} from "./navigationState";
import { runFinishedNotice, queuedSecretIds } from "./notifications";
import {
	type AnsweredSecret,
	answeredFrom,
	applySecretEvent,
	mergeAnsweredSecrets,
	parseAnsweredSecrets,
	hydratePendingSecrets,
	parsePendingSecrets,
} from "./pendingSecrets";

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

export interface WorkspaceInfo {
	name: string;
	title: string;
	kind: string;
	personal: boolean;
	running: boolean;
	status: string;
	stage: string | undefined;
	error: string | undefined;
	engine?: string | undefined;
}

export interface ConversationInfo {
	id: string;
	title: string;
	root: boolean;
	hidden: boolean;
	running: boolean;
	unread: boolean;
	lastEntryId: string | undefined;
	updatedAt: number | undefined;
	tokens: number;
	cost: number;
	parent: string | undefined;
	children?: string[] | undefined;
	model?: string | undefined;
	thinking?: string | undefined;
	runsOk?: number | undefined;
	runsFailed?: number | undefined;
	filesTouched?: number | undefined;
	subagents?: number | undefined;
}

export interface ConsoleCapabilities {
	steer: boolean;
	subagents: boolean;
	sandbox: string;
}

export interface SandboxInfo {
	engine: string;
	version: string;
	status: string;
	tools: boolean | undefined;
	isolated: boolean | undefined;
	problem: string;
	secretsCount: number;
	secretsRestart: boolean;
	secretsProblem: string;
}

export interface ConsoleBinding {
	provider: string;
	modelId: string;
	thinkingLevel: string | undefined;
	thinkingRequested?: string | undefined;
	definition: string | undefined;
}

export interface DraftAttachmentInfo {
	id: string;
	name: string;
	size: number;
	mime: string;
}

export interface DraftInfo {
	text: string;
	attachments: DraftAttachmentInfo[];
	updatedAt: number | undefined;
}

export interface InheritedFlags {
	model: boolean;
	thinking: boolean;
	agent: boolean;
}

export interface ConsoleCan {
	makeRoom: boolean;
	create: boolean;
	fork: boolean;
	hide: boolean;
	rename: boolean;
	model: boolean;
	administer: boolean;
}

export interface WorkspaceStateView {
	workspace: WorkspaceInfo;
	workspaces: WorkspaceInfo[];
	conversations: ConversationInfo[];
	activeConversationId: string | undefined;
	providers: ProviderInfo[];
	engines: WorkspaceEngineInfo[];
	agent: ConsoleBinding | undefined;
	defaultModel: ConsoleBinding | undefined;
	defaultThinking: string;
	defaultAgent: string;
	agents: AgentOption[];
	draft: DraftInfo | undefined;
	inherited: InheritedFlags;
	subagent: boolean;
	can: ConsoleCan;
	resolvedAgentName: string | undefined;
	capabilities: ConsoleCapabilities;
	sandbox: SandboxInfo | undefined;
	workerUp: boolean | undefined;
	workerError: string | undefined;
	workerPid: number | undefined;
	runStartedAt?: number | undefined;
	runElapsedMs?: number | undefined;
	updateSummary?: UpdateSummaryView | undefined;
	/** The workspace's durable pending secret requests. */
	pending: WireSecretEvent[];
	/** Closed requests, so their cards stay one line. */
	answeredSecrets: AnsweredSecret[];
	/** The install's admin role, which is not a room role. */
	admin: boolean;
}

export interface WorkspaceStatusInfo {
	status: string | undefined;
	stage: string | undefined;
	error: string | undefined;
}

export interface FrameData {
	entries: WireEntry[];
	conversationId: string | undefined;
	before: string | undefined;
	docs: WireView["docs"] | undefined;
	senders: Record<string, WireSender>;
}

export interface ConversationGroup {
	label: string;
	items: ConversationInfo[];
}

export function parseWorkspace(raw: unknown, fallbackName: string): WorkspaceInfo {
	const record = isRecord(raw) ? raw : {};
	const name = textOf(record.name) ?? fallbackName;
	const kindField = textOf(record.kind);
	const personal =
		booleanOf(record.personal) ?? (kindField === "personal" || name === "personal");
	const kind = kindField ?? (personal ? "personal" : "room");
	const running = booleanOf(record.running) ?? false;
	const status = textOf(record.status) ?? (running ? "ready" : "stopped");
	const engine = textOf(record.engine);
	return {
		name,
		title: textOf(record.title) ?? name,
		kind,
		personal,
		running,
		status,
		stage: textOf(record.stage),
		error: textOf(record.error),
		...(engine === undefined || engine === "" ? {} : { engine }),
	};
}

export function parseConversation(raw: unknown): ConversationInfo | undefined {
	if (!isRecord(raw)) return undefined;
	const rawId = raw.id;
	const id =
		typeof rawId === "string"
			? rawId
			: typeof rawId === "number" && Number.isFinite(rawId)
				? String(rawId)
				: "";
	if (id === "") return undefined;
	const title = textOf(raw.title)?.trim();
	const children = Array.isArray(raw.children)
		? raw.children.filter((item): item is string => typeof item === "string")
		: undefined;
	const model = textOf(raw.model);
	const thinking = textOf(raw.thinking);
	const runsOk = numberOf(raw.runsOk);
	const runsFailed = numberOf(raw.runsFailed);
	const filesTouched = numberOf(raw.filesTouched);
	const subagents = numberOf(raw.subagents);
	const rawLast = raw.lastEntryId;
	const lastEntryId =
		typeof rawLast === "string"
			? rawLast
			: typeof rawLast === "number" && Number.isFinite(rawLast)
				? String(rawLast)
				: undefined;
	return {
		id,
		title: title === undefined || title === "" ? "Untitled" : title,
		root: booleanOf(raw.root) ?? true,
		hidden: booleanOf(raw.hidden) ?? false,
		running: booleanOf(raw.running) ?? false,
		unread: false,
		lastEntryId,
		updatedAt: numberOf(raw.updatedAt),
		tokens: numberOf(raw.tokens) ?? 0,
		cost: numberOf(raw.cost) ?? 0,
		parent: textOf(raw.parent),
		...(children === undefined ? {} : { children }),
		...(model === undefined || model === "" ? {} : { model }),
		...(thinking === undefined || thinking === "" ? {} : { thinking }),
		...(runsOk === undefined ? {} : { runsOk }),
		...(runsFailed === undefined ? {} : { runsFailed }),
		...(filesTouched === undefined ? {} : { filesTouched }),
		...(subagents === undefined ? {} : { subagents }),
	};
}

export function parseCapabilities(raw: unknown): ConsoleCapabilities {
	const record = isRecord(raw) ? raw : {};
	return {
		steer: booleanOf(record.steer) ?? true,
		subagents: booleanOf(record.subagents) ?? false,
		sandbox: textOf(record.sandbox) ?? "",
	};
}

export function parseSandbox(raw: unknown): SandboxInfo | undefined {
	if (!isRecord(raw)) return undefined;
	const engine = textOf(raw.engine) ?? "";
	const version = textOf(raw.version) ?? "";
	const status = textOf(raw.status) ?? "";
	const problem = textOf(raw.problem) ?? "";
	const secretsProblem = textOf(raw.secretsProblem) ?? "";
	const tools = booleanOf(raw.tools);
	const isolated = booleanOf(raw.isolated);
	const secretsCount = Array.isArray(raw.secrets) ? raw.secrets.length : 0;
	const secretsRestart = booleanOf(raw.secretsRestart) ?? false;
	if (
		engine === "" &&
		version === "" &&
		status === "" &&
		problem === "" &&
		tools === undefined &&
		isolated === undefined &&
		secretsCount === 0 &&
		secretsProblem === ""
	) {
		return undefined;
	}
	return {
		engine,
		version,
		status,
		tools,
		isolated,
		problem,
		secretsCount,
		secretsRestart,
		secretsProblem,
	};
}

function parseConsoleBinding(raw: unknown): ConsoleBinding | undefined {
	if (!isRecord(raw)) return undefined;
	const provider = textOf(raw.provider) ?? "";
	const modelId = textOf(raw.modelId) ?? "";
	const thinkingLevel = textOf(raw.thinkingLevel);
	const thinkingRequested = textOf(raw.thinkingRequested);
	const definition = textOf(raw.definition);
	if (
		provider === "" &&
		modelId === "" &&
		thinkingLevel === undefined &&
		thinkingRequested === undefined &&
		definition === undefined
	) {
		return undefined;
	}
	return {
		provider,
		modelId,
		thinkingLevel,
		thinkingRequested,
		definition,
	};
}

export function parseDraft(raw: unknown): DraftInfo | undefined {
	if (!isRecord(raw)) return undefined;
	const attachments: DraftAttachmentInfo[] = [];
	if (Array.isArray(raw.attachments)) {
		for (const item of raw.attachments) {
			if (!isRecord(item)) continue;
			const id = textOf(item.id);
			if (id === undefined || id === "") continue;
			attachments.push({
				id,
				name: textOf(item.name) ?? id,
				size: numberOf(item.size) ?? 0,
				mime: textOf(item.mime) ?? "",
			});
		}
	}
	return {
		text: textOf(raw.text) ?? "",
		attachments,
		updatedAt: numberOf(raw.updatedAt),
	};
}

export function parseInherited(raw: unknown): InheritedFlags {
	const record = isRecord(raw) ? raw : {};
	return {
		model: booleanOf(record.model) ?? false,
		thinking: booleanOf(record.thinking) ?? false,
		agent: booleanOf(record.agent) ?? false,
	};
}

function parseCan(raw: unknown): ConsoleCan {
	if (!isRecord(raw)) {
		return {
			makeRoom: true,
			create: true,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: true,
		};
	}
	return {
		makeRoom: booleanOf(raw.makeRoom) ?? false,
		create: booleanOf(raw.create) ?? false,
		fork: booleanOf(raw.fork) ?? false,
		hide: booleanOf(raw.hide) ?? false,
		rename: booleanOf(raw.rename) ?? false,
		model: booleanOf(raw.model) ?? false,
		administer: booleanOf(raw.administer) ?? false,
	};
}

function parseAgents(raw: unknown): AgentOption[] {
	if (!Array.isArray(raw)) return [];
	const agents: AgentOption[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const name = textOf(item.name);
		if (name === undefined || name === "") continue;
		agents.push({
			name,
			description: textOf(item.description),
			source: textOf(item.source),
			layer: textOf(item.layer),
		});
	}
	return agents;
}

export function parseCompactPreview(raw: unknown): CompactPreview {
	const record = isRecord(raw) ? raw : {};
	return {
		conversationId: textOf(record.conversationId) ?? "",
		entries: Math.max(0, Math.trunc(numberOf(record.entries) ?? 0)),
		turns: Math.max(0, Math.trunc(numberOf(record.turns) ?? 0)),
	};
}

export function formatDraftStamp(updatedAt: number): string {
	const date = new Date(updatedAt);
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	return `${hours}:${minutes}`;
}

export function parseEngines(raw: unknown): WorkspaceEngineInfo[] {
	if (!Array.isArray(raw)) return [];
	const engines: WorkspaceEngineInfo[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const name = textOf(item.name);
		if (name === undefined || name === "") continue;
		const problem = textOf(item.problem);
		const version = textOf(item.version);
		engines.push({
			name,
			isolated: booleanOf(item.isolated) ?? false,
			installed: booleanOf(item.installed) ?? false,
			...(booleanOf(item.default) === undefined ? {} : { default: booleanOf(item.default) }),
			...(version === undefined || version === "" ? {} : { version }),
			...(booleanOf(item.substitutes) === undefined
				? {}
				: { substitutes: booleanOf(item.substitutes) }),
			...(problem === undefined || problem === "" ? {} : { problem }),
		});
	}
	return engines;
}

export function parseWorkspaceState(raw: unknown, fallbackName: string): WorkspaceStateView {
	const record = isRecord(raw) ? raw : {};
	const rawWorkspaces = Array.isArray(record.workspaces) ? record.workspaces : [];
	const workspace = parseWorkspace(
		isRecord(record.workspace) ? record.workspace : rawWorkspaces[0],
		fallbackName,
	);
	const workspaces = rawWorkspaces.map((item) => parseWorkspace(item, workspace.name));
	if (!workspaces.some((item) => item.name === workspace.name)) {
		workspaces.unshift(workspace);
	}
	const rawConversations = Array.isArray(record.conversations) ? record.conversations : [];
	const conversations: ConversationInfo[] = [];
	for (const item of rawConversations) {
		const parsed = parseConversation(item);
		if (parsed !== undefined) conversations.push(parsed);
	}
	const active = isRecord(record.conversation)
		? parseConversation(record.conversation)
		: undefined;
	const runRecord = isRecord(record.run) ? record.run : undefined;
	const runStartedAt =
		numberOf(record.runStartedAt) ??
		(runRecord === undefined ? undefined : numberOf(runRecord.startedAt));
	const runElapsedMs =
		numberOf(record.runElapsedMs) ??
		numberOf(record.elapsedMs) ??
		(runRecord === undefined ? undefined : numberOf(runRecord.elapsedMs));
	return {
		workspace,
		workspaces,
		conversations,
		activeConversationId: active?.id,
		providers: parseProviderCatalog({ providers: record.providers }),
		engines: parseEngines(record.engines),
		agent: parseConsoleBinding(record.agent),
		defaultModel: parseConsoleBinding(record.defaultModel),
		defaultThinking: textOf(record.defaultThinking) ?? "",
		defaultAgent: textOf(record.defaultAgent) ?? "",
		agents: parseAgents(record.agents),
		draft: parseDraft(record.draft),
		inherited: parseInherited(record.inherited),
		subagent: booleanOf(record.subagent) ?? false,
		can: parseCan(record.can),
		resolvedAgentName: isRecord(record.resolved) ? textOf(record.resolved.name) : undefined,
		capabilities: parseCapabilities(record.capabilities),
		sandbox: parseSandbox(record.sandbox),
		workerUp: booleanOf(record.workerUp),
		workerError: textOf(record.workerError),
		workerPid: numberOf(record.workerPid),
		runStartedAt,
		runElapsedMs,
		updateSummary: parseUpdateSummary(record.update),
		pending: parsePendingSecrets(record.pending),
		answeredSecrets: parseAnsweredSecrets(record.answeredSecrets),
		admin: booleanOf(record.admin) ?? true,
	};
}

export function parseWorkspaceList(raw: unknown): WorkspaceInfo[] {
	const record = isRecord(raw) ? raw : Array.isArray(raw) ? { workspaces: raw } : {};
	const rawList = Array.isArray(record.workspaces) ? record.workspaces : [];
	const workspaces: WorkspaceInfo[] = [];
	const seen = new Set<string>();
	for (const item of rawList) {
		const rawName = isRecord(item) ? textOf(item.name) : undefined;
		if (rawName === undefined || rawName === "") continue;
		const parsed = parseWorkspace(item, rawName);
		if (seen.has(parsed.name)) continue;
		seen.add(parsed.name);
		workspaces.push(parsed);
	}
	return workspaces;
}

// The remembered or default name can be the admin's "personal", which a member cannot see: their own
// workspace is named after their address and is marked personal in the listing.
export function workspaceNameAfterListing(
	workspaces: WorkspaceInfo[],
	selectedName: string,
): string {
	if (workspaces.length === 0) return selectedName;
	if (workspaces.some((item) => item.name === selectedName)) return selectedName;
	return workspaces.find((item) => item.personal)?.name ?? workspaces[0]?.name ?? selectedName;
}

export function parseWorkspaceStatus(raw: unknown): WorkspaceStatusInfo {
	if (typeof raw === "string") {
		return { status: raw, stage: undefined, error: undefined };
	}
	const record = isRecord(raw) ? raw : {};
	return {
		status: textOf(record.status),
		stage: textOf(record.stage),
		error: textOf(record.error),
	};
}

export function applyWorkspaceStatus(
	workspace: WorkspaceInfo,
	status: WorkspaceStatusInfo,
): WorkspaceInfo {
	const nextStatus = status.status ?? workspace.status;
	const nextStage =
		status.stage !== undefined
			? status.stage
			: status.status === "failed"
				? undefined
				: workspace.stage;
	const nextError =
		status.error !== undefined
			? status.error
			: status.status === undefined || status.status === "failed"
				? workspace.error
				: undefined;
	return {
		...workspace,
		status: nextStatus,
		running:
			nextStatus === "ready" ? true : nextStatus === "opening" ? false : workspace.running,
		stage: nextStage,
		error: nextError,
	};
}

export function markWorkspaceOpening(workspace: WorkspaceInfo): WorkspaceInfo {
	return {
		...workspace,
		status: "opening",
		running: false,
		stage: workspace.status === "opening" ? workspace.stage : undefined,
		error: undefined,
	};
}

export function openingWorkspace(name: string, known: WorkspaceInfo | undefined): WorkspaceInfo {
	const base = known ?? parseWorkspace(undefined, name);
	return markWorkspaceOpening({ ...base, name, title: base.title === "" ? name : base.title });
}

function mergeListedWorkspace(
	existing: WorkspaceInfo | undefined,
	item: WorkspaceInfo,
	selectedName: string,
	selectedLoading: boolean,
): WorkspaceInfo {
	if (item.name !== selectedName) return item;
	if (!selectedLoading) return existing ?? item;
	return {
		...item,
		status: "opening",
		running: false,
		stage: existing?.stage ?? (item.status === "opening" ? item.stage : undefined),
		error: undefined,
	};
}

export function mergeWorkspaceLists(
	previous: WorkspaceInfo[],
	incoming: WorkspaceInfo[],
	selectedName: string,
	selectedLoading: boolean,
): WorkspaceInfo[] {
	if (incoming.length === 0) return previous;
	if (previous.length === 0) {
		return incoming.map((item) =>
			mergeListedWorkspace(undefined, item, selectedName, selectedLoading),
		);
	}
	const incomingByName = new Map(incoming.map((workspace) => [workspace.name, workspace]));
	const ordered: WorkspaceInfo[] = [];
	for (const item of previous) {
		const next = incomingByName.get(item.name);
		if (next === undefined) continue;
		ordered.push(mergeListedWorkspace(item, next, selectedName, selectedLoading));
		incomingByName.delete(item.name);
	}
	for (const item of incoming) {
		if (!incomingByName.has(item.name)) continue;
		ordered.push(mergeListedWorkspace(undefined, item, selectedName, selectedLoading));
	}
	return ordered;
}

function mergeResolvedWorkspaces(
	previous: WorkspaceInfo[],
	resolved: WorkspaceInfo[],
): WorkspaceInfo[] {
	if (resolved.length === 0) return previous;
	if (previous.length === 0) return resolved;
	const resolvedByName = new Map(resolved.map((workspace) => [workspace.name, workspace]));
	const ordered: WorkspaceInfo[] = [];
	const seen = new Set<string>();
	for (const item of previous) {
		seen.add(item.name);
		ordered.push(resolvedByName.get(item.name) ?? item);
	}
	for (const item of resolved) {
		if (seen.has(item.name)) continue;
		ordered.push(item);
	}
	return ordered;
}

export function parseEntries(raw: unknown): WireEntry[] {
	if (!Array.isArray(raw)) return [];
	const entries: WireEntry[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const rawId = item.id;
		const id =
			typeof rawId === "number"
				? rawId
				: typeof rawId === "string" && rawId !== ""
					? Number(rawId)
					: Number.NaN;
		const kind = textOf(item.kind);
		if (!Number.isFinite(id) || kind === undefined || kind === "") continue;
		// Wire boundary: id and kind are checked; model/data are gateway-owned and read
		// defensively by toTranscript.
		const entry: WireEntry = { id, kind };
		if (Array.isArray(item.model)) entry.model = item.model as WireMessage[];
		if (item.data !== undefined) {
			entry.data = item.data as NonNullable<WireEntry["data"]>;
		}
		entries.push(entry);
	}
	return entries;
}

function parseLiveBlocks(raw: unknown): string | WireContentBlock[] {
	if (typeof raw === "string") return raw;
	if (!Array.isArray(raw)) return "";
	const blocks: WireContentBlock[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const type = textOf(item.type);
		if (type === undefined || type === "") continue;
		const block: WireContentBlock = { type };
		const text = textOf(item.text);
		if (text !== undefined) block.text = text;
		const thinking = textOf(item.thinking);
		if (thinking !== undefined) block.thinking = thinking;
		if (typeof item.redacted === "boolean") block.redacted = item.redacted;
		const id = textOf(item.id);
		if (id !== undefined) block.id = id;
		const name = textOf(item.name);
		if (name !== undefined) block.name = name;
		if (item.arguments !== undefined) block.arguments = item.arguments;
		const data = textOf(item.data);
		if (data !== undefined) block.data = data;
		const mimeType = textOf(item.mimeType);
		if (mimeType !== undefined) block.mimeType = mimeType;
		blocks.push(block);
	}
	return blocks;
}

function parseLiveMessage(raw: unknown): WireMessage | undefined {
	if (!isRecord(raw)) return undefined;
	const message: WireMessage = { content: parseLiveBlocks(raw.content) };
	const stopReason = textOf(raw.stopReason);
	if (stopReason !== undefined) message.stopReason = stopReason;
	const errorMessage = textOf(raw.errorMessage);
	if (errorMessage !== undefined) message.errorMessage = errorMessage;
	const provider = textOf(raw.provider);
	if (provider !== undefined) message.provider = provider;
	const model = textOf(raw.model);
	if (model !== undefined) message.model = model;
	const timestamp = numberOf(raw.timestamp);
	if (timestamp !== undefined) message.timestamp = timestamp;
	const toolCallId = textOf(raw.toolCallId);
	if (toolCallId !== undefined) message.toolCallId = toolCallId;
	const toolName = textOf(raw.toolName);
	if (toolName !== undefined) message.toolName = toolName;
	if (typeof raw.isError === "boolean") message.isError = raw.isError;
	const usage = parseUsageValue(raw.usage);
	if (usage !== undefined) message.usage = usage;
	return message;
}

function parseUsageValue(raw: unknown): WireUsage | undefined {
	if (!isRecord(raw)) return undefined;
	const input = numberOf(raw.input) ?? 0;
	const output = numberOf(raw.output) ?? 0;
	const cacheRead = numberOf(raw.cacheRead);
	const cacheWrite = numberOf(raw.cacheWrite);
	const totalTokens = numberOf(raw.totalTokens);
	const rawCost = isRecord(raw.cost) ? raw.cost : undefined;
	const cost =
		rawCost === undefined
			? undefined
			: {
					...(numberOf(rawCost.input) === undefined
						? {}
						: { input: numberOf(rawCost.input) }),
					...(numberOf(rawCost.output) === undefined
						? {}
						: { output: numberOf(rawCost.output) }),
					...(numberOf(rawCost.cacheRead) === undefined
						? {}
						: { cacheRead: numberOf(rawCost.cacheRead) }),
					...(numberOf(rawCost.cacheWrite) === undefined
						? {}
						: { cacheWrite: numberOf(rawCost.cacheWrite) }),
					...(numberOf(rawCost.total) === undefined
						? {}
						: { total: numberOf(rawCost.total) }),
				};
	return {
		input,
		output,
		...(cacheRead === undefined ? {} : { cacheRead }),
		...(cacheWrite === undefined ? {} : { cacheWrite }),
		...(totalTokens === undefined ? {} : { totalTokens }),
		...(cost === undefined ? {} : { cost }),
	};
}

function parseUsageState(raw: unknown): WireUsageState | undefined {
	if (!isRecord(raw)) return undefined;
	const models: Record<string, WireUsage> = {};
	const tools: Record<string, WireUsage> = {};
	let found = false;
	if (isRecord(raw.models)) {
		for (const [key, value] of Object.entries(raw.models)) {
			const usage = parseUsageValue(value);
			if (usage === undefined) continue;
			models[key] = usage;
			found = true;
		}
	}
	if (isRecord(raw.tools)) {
		for (const [key, value] of Object.entries(raw.tools)) {
			const usage = parseUsageValue(value);
			if (usage === undefined) continue;
			tools[key] = usage;
			found = true;
		}
	}
	if (!found) return undefined;
	return { models, tools };
}

function parseInboxItem(raw: unknown): WireInboxItem | undefined {
	if (!isRecord(raw)) return undefined;
	const rawId = raw.id;
	const id =
		typeof rawId === "string"
			? rawId
			: typeof rawId === "number" && Number.isFinite(rawId)
				? String(rawId)
				: "";
	const mode = textOf(raw.mode);
	if (id === "" || mode === undefined || mode === "") return undefined;
	const content = typeof raw.content === "string" ? raw.content : parseLiveBlocks(raw.content);
	return { id, mode, content };
}

function parseSenders(raw: unknown): Record<string, WireSender> {
	const senders: Record<string, WireSender> = {};
	if (!isRecord(raw)) return senders;
	for (const [entryId, value] of Object.entries(raw)) {
		if (!isRecord(value)) continue;
		const conversationId = textOf(value.conversationId) ?? "";
		const kind = textOf(value.kind);
		if (conversationId === "" || kind === undefined || kind === "") continue;
		const name = textOf(value.name);
		senders[entryId] = {
			conversationId,
			kind,
			...(name === undefined || name === "" ? {} : { name }),
		};
	}
	return senders;
}

function parseDocs(raw: unknown): WireView["docs"] | undefined {
	if (!isRecord(raw)) return undefined;
	const docs: NonNullable<WireView["docs"]> = {};
	const rawLive = isRecord(raw["pi.live"]) ? raw["pi.live"] : undefined;
	if (rawLive !== undefined) {
		const tools: WireLiveTool[] = [];
		if (Array.isArray(rawLive.tools)) {
			for (const item of rawLive.tools) {
				if (!isRecord(item)) continue;
				const callId = textOf(item.callId);
				const name = textOf(item.name);
				if (callId === undefined || name === undefined) continue;
				const tool: WireLiveTool = { callId, name };
				const output = textOf(item.output);
				if (output !== undefined) tool.output = output;
				const status = textOf(item.status);
				if (status !== undefined) tool.status = status;
				if (Array.isArray(item.diagnostics)) {
					const diagnostics: {
						severity?: string;
						message?: string;
						code?: string;
					}[] = [];
					for (const diagnostic of item.diagnostics) {
						if (!isRecord(diagnostic)) continue;
						const severity = textOf(diagnostic.severity);
						const message = textOf(diagnostic.message);
						const code = textOf(diagnostic.code);
						diagnostics.push({
							...(severity === undefined ? {} : { severity }),
							...(message === undefined ? {} : { message }),
							...(code === undefined ? {} : { code }),
						});
					}
					tool.diagnostics = diagnostics;
				}
				tools.push(tool);
			}
		}
		const generation = isRecord(rawLive.generation) ? rawLive.generation : undefined;
		const message = generation !== undefined ? parseLiveMessage(generation.message) : undefined;
		const rawRun = isRecord(rawLive.run) ? rawLive.run : undefined;
		const runStartedAt = rawRun === undefined ? undefined : numberOf(rawRun.startedAt);
		const runElapsedMs = rawRun === undefined ? undefined : numberOf(rawRun.elapsedMs);
		const run =
			runStartedAt === undefined && runElapsedMs === undefined
				? undefined
				: {
						...(runStartedAt === undefined ? {} : { startedAt: runStartedAt }),
						...(runElapsedMs === undefined ? {} : { elapsedMs: runElapsedMs }),
					};
		if (Array.isArray(rawLive.tools) || message !== undefined || run !== undefined) {
			docs["pi.live"] = {
				...(Array.isArray(rawLive.tools) ? { tools } : {}),
				...(message === undefined ? {} : { generation: { message } }),
				...(run === undefined ? {} : { run }),
			};
		}
	}
	const rawInbox = isRecord(raw["pi.inbox"]) ? raw["pi.inbox"] : undefined;
	if (rawInbox !== undefined && Array.isArray(rawInbox.items)) {
		const items: WireInboxItem[] = [];
		for (const item of rawInbox.items) {
			const parsed = parseInboxItem(item);
			if (parsed !== undefined) items.push(parsed);
		}
		docs["pi.inbox"] = { items };
	}
	const usage = parseUsageState(raw["pi.usage"]);
	if (usage !== undefined) docs["pi.usage"] = usage;
	if (
		docs["pi.live"] === undefined &&
		docs["pi.inbox"] === undefined &&
		docs["pi.usage"] === undefined
	) {
		return undefined;
	}
	return docs;
}
export function parseFrameData(raw: unknown): FrameData {
	if (!isRecord(raw)) {
		return {
			entries: [],
			conversationId: undefined,
			before: undefined,
			docs: undefined,
			senders: {},
		};
	}
	const value = isRecord(raw.value) ? raw.value : isRecord(raw.entries) ? raw : undefined;
	const rawEntries = value !== undefined && Array.isArray(value.entries) ? value.entries : [];
	const beforeRaw = value?.before;
	const before =
		typeof beforeRaw === "string" && beforeRaw !== ""
			? beforeRaw
			: typeof beforeRaw === "number" && Number.isFinite(beforeRaw)
				? String(beforeRaw)
				: undefined;
	const conversationRaw = value !== undefined ? value.conversation : undefined;
	const conversationId =
		typeof raw.conversationId === "string"
			? raw.conversationId
			: isRecord(conversationRaw)
				? textOf(conversationRaw.id)
				: undefined;
	const acornd = isRecord(raw.acornd) ? raw.acornd : undefined;
	const senders = parseSenders(acornd?.senders ?? raw.senders);
	return {
		entries: parseEntries(rawEntries),
		conversationId,
		before,
		docs: value !== undefined ? parseDocs(value.docs) : undefined,
		senders,
	};
}

export function mergeEntries(current: WireEntry[], incoming: WireEntry[]): WireEntry[] {
	const byId = new Map<string, WireEntry>();
	for (const entry of current) byId.set(String(entry.id), entry);
	for (const entry of incoming) byId.set(String(entry.id), entry);
	return [...byId.values()].sort((left, right) => left.id - right.id);
}

export function formatConversationAge(
	updatedAt: number | undefined,
	now: Date = new Date(),
): string {
	return formatMoved(updatedAt, now);
}

export function formatConversationCost(cost: number): string {
	return `$${cost.toFixed(2)}`;
}

/** File sizes as the worker writes them in transcript captions. */
export function formatAttachmentSize(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
	return `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;
}

export interface ComposerAttachment {
	key: string;
	name: string;
	size: number;
	mime: string;
	status: "uploading" | "ready" | "failed";
	id?: string | undefined;
	error?: string | undefined;
}

export function readyAttachmentsOf(
	attachments: readonly ComposerAttachment[],
): DraftAttachmentInfo[] {
	const ready: DraftAttachmentInfo[] = [];
	for (const attachment of attachments) {
		if (attachment.status !== "ready" || attachment.id === undefined) continue;
		ready.push({
			id: attachment.id,
			name: attachment.name,
			size: attachment.size,
			mime: attachment.mime,
		});
	}
	return ready;
}

export function draftAttachmentsToChips(
	attachments: readonly DraftAttachmentInfo[],
): ComposerAttachment[] {
	return attachments.map((attachment, index) => ({
		key: `draft-${attachment.id}-${index}`,
		id: attachment.id,
		name: attachment.name,
		size: attachment.size,
		mime: attachment.mime,
		status: "ready" as const,
	}));
}

export type QueuedMode = "followUp" | "steer";

export interface QueuedInboxItem {
	id: string;
	mode: QueuedMode;
	text: string;
}

function contentTextOf(content: string | WireContentBlock[] | undefined): string {
	if (content === undefined) return "";
	if (typeof content === "string") return content.trim();
	return content
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("\n")
		.trim();
}

/** Messages people sent that wait in the harness inbox; `write` drafts are not shown. */
export function inboxItemsFromDocs(docs: WireView["docs"] | undefined): QueuedInboxItem[] {
	const items = docs?.["pi.inbox"]?.items;
	if (items === undefined) return [];
	const out: QueuedInboxItem[] = [];
	for (const item of items) {
		if (item.mode !== "followUp" && item.mode !== "steer") continue;
		const text = contentTextOf(item.content);
		if (text === "") continue;
		out.push({ id: item.id, mode: item.mode, text });
	}
	return out;
}

function wireEntryUserText(entry: WireEntry): string {
	if (entry.kind !== "pi.user" && entry.kind !== "acornd.message") return "";
	return (entry.model ?? [])
		.map((message) =>
			typeof message.content === "string"
				? message.content
				: message.content
						.filter((block) => block.type === "text" && typeof block.text === "string")
						.map((block) => block.text ?? "")
						.join("\n"),
		)
		.join("\n")
		.trim();
}

/** Remember inbox modes and claim each landed message by its words, once by entry id. */
export function claimLandedMarks(
	sent: Map<string, QueuedMode>,
	docs: WireView["docs"] | undefined,
	entries: readonly WireEntry[],
): Record<string, QueuedMode> {
	for (const item of inboxItemsFromDocs(docs)) sent.set(item.text, item.mode);
	const claims: Record<string, QueuedMode> = {};
	for (const entry of entries) {
		const text = wireEntryUserText(entry);
		if (text === "") continue;
		const mode = sent.get(text);
		if (mode === undefined) continue;
		sent.delete(text);
		claims[String(entry.id)] = mode;
	}
	return claims;
}

export interface OptimisticQueuedRecord {
	id: string;
	key: string;
	workspace: string;
	conversation: string;
	text: string;
	mode: QueuedMode;
	baseline: readonly string[];
}

export interface QueuedRow {
	key: string;
	submissionId?: string | undefined;
	text: string;
	mode: QueuedMode;
	optimistic: boolean;
	cancelling?: boolean | undefined;
}

export interface QueuedMerge {
	rows: QueuedRow[];
	matchedOptimisticIds: string[];
}

/** One row per server inbox item and per unmatched optimistic send, matched oldest-first. */
export function mergeQueuedRows(
	server: readonly QueuedInboxItem[],
	optimistic: readonly OptimisticQueuedRecord[],
	withdrawnIds: readonly string[] = [],
): QueuedMerge {
	const withdrawn = new Set(withdrawnIds);
	const rows: QueuedRow[] = [];
	for (const item of server) {
		if (withdrawn.has(item.id)) continue;
		rows.push({
			key: `server-${item.id}`,
			submissionId: item.id,
			text: item.text,
			mode: item.mode,
			optimistic: false,
		});
	}
	const matched = new Set<string>();
	for (const item of server) {
		if (withdrawn.has(item.id)) continue;
		const match = optimistic.find(
			(candidate) =>
				!matched.has(candidate.id) &&
				candidate.text === item.text &&
				candidate.mode === item.mode,
		);
		if (match !== undefined) matched.add(match.id);
	}
	const matchedOptimisticIds = [...matched];
	for (const item of optimistic) {
		if (matched.has(item.id)) continue;
		rows.push({
			key: `optimistic-${item.id}`,
			text: item.text,
			mode: item.mode,
			optimistic: true,
		});
	}
	return { rows, matchedOptimisticIds };
}

/** Drop optimistic records once the inbox echoes them or their user entry lands. */
export function pruneOptimisticQueued(
	optimistic: readonly OptimisticQueuedRecord[],
	server: readonly QueuedInboxItem[],
	committed: readonly EntryView[],
): OptimisticQueuedRecord[] {
	if (optimistic.length === 0) return [];
	const remaining = [...optimistic];
	for (const item of server) {
		const index = remaining.findIndex(
			(candidate) => candidate.text === item.text && candidate.mode === item.mode,
		);
		if (index < 0) continue;
		remaining.splice(index, 1);
	}
	if (remaining.length === 0) return remaining;
	const users = committed.filter((entry) => entry.kind === "user");
	const claimed = new Set<string>();
	for (const entry of users) {
		if (entry.kind !== "user") continue;
		const index = remaining.findIndex(
			(candidate) => candidate.text === entry.text && !candidate.baseline.includes(entry.id),
		);
		if (index < 0 || claimed.has(entry.id)) continue;
		claimed.add(entry.id);
		remaining.splice(index, 1);
	}
	return remaining;
}

function startOfDay(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function groupConversations(
	conversations: ConversationInfo[],
	now: Date = new Date(),
): ConversationGroup[] {
	const visible = conversations.filter((conversation) => !conversation.hidden);
	const sorted = [...visible].sort(
		(left, right) =>
			(right.updatedAt ?? Number.NEGATIVE_INFINITY) -
			(left.updatedAt ?? Number.NEGATIVE_INFINITY),
	);
	const buckets: Record<"today" | "yesterday" | "week" | "older", ConversationInfo[]> = {
		today: [],
		yesterday: [],
		week: [],
		older: [],
	};
	const undated: ConversationInfo[] = [];
	const todayStart = startOfDay(now);
	for (const conversation of sorted) {
		if (conversation.updatedAt === undefined) {
			undated.push(conversation);
			continue;
		}
		const age = Math.round(
			(todayStart - startOfDay(new Date(conversation.updatedAt))) / 86_400_000,
		);
		if (age <= 0) buckets.today.push(conversation);
		else if (age === 1) buckets.yesterday.push(conversation);
		else if (age <= 7) buckets.week.push(conversation);
		else buckets.older.push(conversation);
	}
	const groups: ConversationGroup[] = [
		{ label: "Today", items: buckets.today },
		{ label: "Yesterday", items: buckets.yesterday },
		{ label: "This week", items: buckets.week },
		{ label: "Older", items: buckets.older },
	].filter((group) => group.items.length > 0);
	if (undated.length > 0) groups.push({ label: "", items: undated });
	return groups;
}

function eventError(data: unknown): string {
	if (typeof data === "string" && data !== "") return data;
	if (isRecord(data)) {
		const message = textOf(data.error) ?? textOf(data.message);
		if (message !== undefined && message !== "") return message;
	}
	return "Disconnected";
}

export type StreamState = "idle" | "open" | "disconnected" | "reconnecting";

export interface ComposerChips {
	agent: string;
	model: string;
	thinking: string;
}

export type ComposerBlocked = "no-provider" | "no-model" | null;

interface WorkspaceExtras {
	providers: ProviderInfo[];
	engines: WorkspaceEngineInfo[];
	agent: ConsoleBinding | undefined;
	defaultModel: ConsoleBinding | undefined;
	defaultThinking: string;
	defaultAgent: string;
	agents: AgentOption[];
	inherited: InheritedFlags;
	subagent: boolean;
	can: ConsoleCan;
	resolvedAgentName: string | undefined;
	capabilities: ConsoleCapabilities;
	sandbox: SandboxInfo | undefined;
	workerUp: boolean | undefined;
	workerError: string | undefined;
	workerPid: number | undefined;
	runStartedAt: number | undefined;
	runElapsedMs: number | undefined;
	updateSummary: UpdateSummaryView | undefined;
}

const EMPTY_CAN: ConsoleCan = {
	makeRoom: true,
	create: true,
	fork: true,
	hide: true,
	rename: true,
	model: true,
	administer: true,
};

const EMPTY_INHERITED: InheritedFlags = { model: false, thinking: false, agent: false };

const EMPTY_CAPABILITIES: ConsoleCapabilities = {
	steer: true,
	subagents: false,
	sandbox: "",
};

const EMPTY_EXTRAS: WorkspaceExtras = {
	providers: [],
	engines: [],
	agent: undefined,
	defaultModel: undefined,
	defaultThinking: "",
	defaultAgent: "",
	agents: [],
	inherited: EMPTY_INHERITED,
	subagent: false,
	can: EMPTY_CAN,
	resolvedAgentName: undefined,
	capabilities: EMPTY_CAPABILITIES,
	sandbox: undefined,
	workerUp: undefined,
	workerError: undefined,
	workerPid: undefined,
	runStartedAt: undefined,
	runElapsedMs: undefined,
	updateSummary: undefined,
};

export interface ComposerPins {
	providers: ProviderInfo[];
	agent: ConsoleBinding | undefined;
	defaultModel: ConsoleBinding | undefined;
	defaultThinking: string;
	defaultAgent: string;
	inherited: InheritedFlags;
	agents: AgentOption[];
	subagent: boolean;
	can: ConsoleCan;
	resolvedAgentName: string | undefined;
	hasConversation: boolean;
}

export function authenticatedModelProviders(providers: ProviderInfo[]): ProviderInfo[] {
	return providers.filter((provider) => provider.authenticated && provider.models.length > 0);
}

export function thinkingLevelsFor(
	providers: ProviderInfo[],
	providerId: string,
	modelId: string,
): string[] {
	if (providerId === "" || modelId === "") return [];
	const provider = providers.find((entry) => entry.id === providerId);
	const model = provider?.models.find((entry) => entry.id === modelId);
	return model?.thinkingLevels ?? [];
}

export function inheritedPinLabel(inherited: InheritedFlags): string {
	if (inherited.model && inherited.thinking && inherited.agent) return "inherits install";
	return "pinned";
}

/** The optimistic run's view of the backend, until a state confirms it and then ends it. */
export interface PendingRunState {
	confirmed: boolean;
	falseCount: number;
}

export function nextPendingRun(
	current: PendingRunState | null,
	backendRunning: boolean | undefined,
): PendingRunState | null {
	if (current === null || backendRunning === undefined) return current;
	if (backendRunning) {
		return current.confirmed ? current : { confirmed: true, falseCount: 0 };
	}
	if (current.confirmed) return null;
	const falseCount = current.falseCount + 1;
	return falseCount >= 2 ? null : { confirmed: false, falseCount };
}

export function composerBlockedFor(providers: ProviderInfo[]): ComposerBlocked {
	const anyAuthenticated = providers.some((provider) => provider.authenticated);
	if (!anyAuthenticated) return "no-provider";
	const usableModel = providers.some(
		(provider) => provider.authenticated && provider.models.length > 0,
	);
	return usableModel ? null : "no-model";
}

export function composerChipsFor(input: {
	agent: ConsoleBinding | undefined;
	defaultModel: ConsoleBinding | undefined;
	defaultThinking: string;
	defaultAgent: string;
}): ComposerChips {
	return {
		agent: input.agent?.definition || input.defaultAgent || "general",
		model: input.agent?.modelId || input.defaultModel?.modelId || "none",
		thinking: input.agent?.thinkingLevel || input.defaultThinking || "none",
	};
}

function lastAssistantUsage(entries: readonly WireEntry[]): WireUsage | undefined {
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (entry?.kind !== "pi.assistant") continue;
		const message = entry.model?.[0];
		if (message?.usage !== undefined) return message.usage;
	}
	return undefined;
}

export function contextUsedOf(
	entries: readonly WireEntry[],
	docs: WireView["docs"] | undefined,
): number | undefined {
	const usage = docs?.["pi.live"]?.generation?.message?.usage ?? lastAssistantUsage(entries);
	if (usage === undefined) return undefined;
	return (usage.input ?? 0) + (usage.cacheRead ?? 0);
}

export interface GatewayConsoleData {
	workspaceName: string;
	workspace: WorkspaceInfo | undefined;
	workspaces: WorkspaceInfo[];
	conversations: ConversationInfo[];
	selectedConversationId: string | undefined;
	entries: EntryView[];
	hasEarlier: boolean;
	loadingEarlier: boolean;
	loadingWorkspace: boolean;
	workspaceError: string | null;
	transcriptError: string | null;
	conversationError: string | null;
	streamState: StreamState;
	composerBlocked: ComposerBlocked;
	composerChips: ComposerChips;
	pins: ComposerPins;
	commands: SlashCommand[];
	/** The open conversation's requests the card can answer. */
	secretRequests: WireSecretEvent[];
	/** The open conversation's closed requests. */
	answeredSecrets: AnsweredSecret[];
	/** The card a person chose from the list, until the transcript has shown it. */
	secretJump: string | undefined;
	jumpToSecret(requestId: string): void;
	clearSecretJump(): void;
	/** Typed, unsaved secret values by request id. Never written anywhere. */
	secretTyped: Map<string, string>;
	/** Every pending request in the workspace, for the list and the badges. */
	pendingSecrets: WireSecretEvent[];
	/** Whether the caller is the install's admin, who alone may save a global secret. */
	secretAdmin: boolean;
	substitutes: boolean;
	contextUsed: number | undefined;
	contextWindow: number | undefined;
	contextText: string | undefined;
	ambient: AmbientState | undefined;
	workerError: string | undefined;
	harnessDown: boolean;
	composerText: string;
	draftStamp: number | undefined;
	attachments: ComposerAttachment[];
	uploadingAttachments: number;
	capabilities: ConsoleCapabilities;
	steerable: boolean;
	queuedRows: QueuedRow[];
	inspector: InspectorData;
	running: boolean;
	working: boolean;
	updateSummary?: UpdateSummaryView | undefined;
	attachFiles(files: File[]): void;
	removeAttachment(key: string): void;
	answerSecret(requestId: string, input: SecretAnswerInput | SecretRemoveInput): Promise<void>;
	cancelSecret(requestId: string): Promise<void>;
	cancelQueued(submissionId: string): Promise<boolean>;
	selectWorkspace(name: string): void;
	selectConversation(id: string): void;
	loadEarlier(): Promise<void>;
	retryWorkspace(): void;
	reconnectStream(): void;
	newConversation(): Promise<boolean>;
	sendMessage(text: string, whenBusy?: QueuedMode | null): Promise<boolean>;
	abortConversation(conversationId?: string): Promise<boolean>;
	renameConversation(conversationId: string, title: string): Promise<boolean>;
	hideConversation(conversationId: string, hidden: boolean): Promise<boolean>;
	forkConversation(at: string): Promise<boolean>;
	compactPreview(conversationId: string): Promise<CompactPreview>;
	compactConversation(conversationId: string): Promise<void>;
	setConversationAgent(change: ConversationAgentChange): Promise<boolean>;
	setComposerText(value: string): void;
	clearConversationError(): void;
}

function initialConversationId(parsed: WorkspaceStateView): string | undefined {
	if (
		parsed.activeConversationId !== undefined &&
		parsed.conversations.some((item) => item.id === parsed.activeConversationId)
	) {
		return parsed.activeConversationId;
	}
	return parsed.conversations.find((item) => !item.hidden)?.id ?? parsed.conversations[0]?.id;
}

interface ServerDraftState {
	conversationId: string;
	draft: DraftInfo | undefined;
	seq: number;
}

interface PendingDraft {
	key: string;
	workspace: string;
	conversation: string;
	text: string;
	attachments: DraftAttachmentInfo[];
	edit: Draft;
}

interface PendingUserMessage extends PendingUserRecord {
	key: string;
	workspace: string;
	conversation: string;
}

interface PendingRunRecord {
	key: string;
	workspace: string;
	conversation: string;
	baseline: readonly string[];
	state: PendingRunState;
}

const DRAFT_SETTLE_MS = 700;

export function useGatewayConsoleData(
	enabled: boolean,
	gatewayId: string | undefined,
): GatewayConsoleData {
	const [workspaceName, setWorkspaceName] = useState(() => {
		const stored = readStoredWorkspaceForGateway(gatewayId ?? "");
		return stored !== "" ? stored : readActiveWorkspace();
	});
	const [workspace, setWorkspace] = useState<WorkspaceInfo | undefined>(undefined);
	const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
	const [conversations, setConversations] = useState<ConversationInfo[]>([]);
	const [selection, setSelection] = useState<
		{ workspace: string; conversation: string } | undefined
	>(undefined);
	const [extras, setExtras] = useState<WorkspaceExtras>(EMPTY_EXTRAS);
	const [rawEntries, setRawEntries] = useState<WireEntry[]>([]);
	const [docs, setDocs] = useState<WireView["docs"] | undefined>(undefined);
	const [hasEarlier, setHasEarlier] = useState(false);
	const [loadingEarlier, setLoadingEarlier] = useState(false);
	const [loadingWorkspace, setLoadingWorkspace] = useState(false);
	const [workspaceError, setWorkspaceError] = useState<string | null>(null);
	const [transcriptError, setTranscriptError] = useState<string | null>(null);
	const [conversationError, setConversationError] = useState<string | null>(null);
	const [streamState, setStreamState] = useState<StreamState>("idle");
	const [workspaceReload, setWorkspaceReload] = useState(0);
	const [composerText, setComposerTextState] = useState("");
	const [draftStamp, setDraftStamp] = useState<number | undefined>(undefined);
	const [serverDraft, setServerDraft] = useState<ServerDraftState | undefined>(undefined);
	const [pendingMessages, setPendingMessages] = useState<PendingUserMessage[]>([]);
	const [pendingRun, setPendingRun] = useState<PendingRunRecord | null>(null);
	const [senders, setSenders] = useState<Record<string, WireSender>>({});
	const [attachments, setAttachmentsState] = useState<ComposerAttachment[]>([]);
	const [optimisticQueued, setOptimisticQueued] = useState<OptimisticQueuedRecord[]>([]);
	const [withdrawnInbox, setWithdrawnInbox] = useState<string[]>([]);
	const [cancellingInbox, setCancellingInbox] = useState<string[]>([]);
	const [marksByConversation, setMarksByConversation] = useState<
		Record<string, Record<string, QueuedMode>>
	>({});
	const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([]);
	const [secretStore, setSecretStore] = useState<{
		workspace: string;
		items: WireSecretEvent[];
		answered: AnsweredSecret[];
	}>({ workspace: "", items: [], answered: [] });
	const [secretJump, setSecretJump] = useState<string | undefined>(undefined);
	const clearSecretJump = useCallback(() => setSecretJump(undefined), []);
	const [secretTyped] = useState(() => new Map<string, string>());
	const [secretAdmin, setSecretAdmin] = useState(true);
	const pendingSecrets = useMemo(
		() => (secretStore.workspace === workspaceName ? secretStore.items : []),
		[secretStore, workspaceName],
	);
	const workspaceRequestRef = useRef(0);
	const conversationRequestRef = useRef(0);
	const loadingRef = useRef<string | null>(null);
	const hasEarlierRef = useRef(false);
	const cursorRef = useRef<string | undefined>(undefined);
	const loadingWorkspaceRef = useRef(false);
	const sendPendingRef = useRef(false);
	const abortPendingRef = useRef(false);
	const manualReconnectRef = useRef<(() => void) | null>(null);
	const manualDetachRef = useRef<(() => void) | null>(null);
	const lastGatewayRef = useRef<string | undefined>(undefined);
	const runWatchRef = useRef(
		new Map<
			string,
			{
				running: boolean;
				runsFailed: number | undefined;
				startedAt: number | undefined;
				/** The queued requests already waiting when the run started. */
				secrets: ReadonlySet<string>;
			}
		>(),
	);
	const workspaceNameRef = useRef(workspaceName);
	workspaceNameRef.current = workspaceName;
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;
	const workspacesRef = useRef(workspaces);
	workspacesRef.current = workspaces;
	const conversationsRef = useRef(conversations);
	conversationsRef.current = conversations;
	const selectedConversationId =
		selection?.workspace === workspaceName ? selection.conversation : undefined;
	const selectedConversationIdRef = useRef(selectedConversationId);
	selectedConversationIdRef.current = selectedConversationId;
	const selectionRef = useRef<{ workspace: string; conversation: string } | undefined>(selection);
	selectionRef.current = selection;
	useEffect(() => {
		if (!enabled || workspaceName === "") return;
		rememberActiveWorkspace(workspaceName);
		rememberWorkspaceForGateway(gatewayId ?? "", workspaceName);
	}, [enabled, gatewayId, workspaceName]);

	useEffect(() => {
		if (!enabled || selectedConversationId === undefined) return;
		rememberSession(gatewayId ?? "", workspaceName, selectedConversationId);
	}, [enabled, gatewayId, workspaceName, selectedConversationId]);

	const activeKey =
		enabled && selectedConversationId !== undefined
			? `${workspaceName}\u0000${selectedConversationId}`
			: "";
	const keyRef = useRef(activeKey);
	keyRef.current = activeKey;
	const serverDraftSeqRef = useRef(0);
	const draftKeyRef = useRef("");
	const previousDraftKeyRef = useRef("");
	const draftEditRef = useRef<Draft | undefined>(undefined);
	const draftWrittenRef = useRef<StoredDraft | undefined>(undefined);
	const serverDraftRef = useRef<StoredDraft | undefined>(undefined);
	const draftPendingRef = useRef<PendingDraft | null>(null);
	const draftTimerRef = useRef<number | undefined>(undefined);
	const composerTextRef = useRef("");
	const draftStampRef = useRef(draftStamp);
	draftStampRef.current = draftStamp;
	const rawEntriesRef = useRef(rawEntries);
	rawEntriesRef.current = rawEntries;
	const pendingSeqRef = useRef(0);
	const pendingRunRef = useRef<PendingRunRecord | null>(pendingRun);
	pendingRunRef.current = pendingRun;
	const latestRunningRef = useRef(new Map<string, boolean>());
	const sendTokenRef = useRef(0);
	const activeSendKeyRef = useRef("");
	const actionSeqRef = useRef<Record<string, number>>({});
	const attachmentsRef = useRef<ComposerAttachment[]>([]);
	const attachmentSeqRef = useRef(0);
	const cancellingRef = useRef(new Set<string>());
	const runningRef = useRef(false);
	const sentMarksRef = useRef(new Map<string, QueuedMode>());
	const pendingSecretsRef = useRef(pendingSecrets);
	pendingSecretsRef.current = pendingSecrets;
	const notifiedSecretsRef = useRef(new Set<string>());

	/** A secret event that names no conversation belongs to the stream that carried it. */
	const receiveSecret = useCallback(
		(workspaceKey: string, streamConversation: string, raw: unknown): void => {
			const secret = parseSecretEvent(raw);
			if (secret === undefined) return;
			const event = {
				...secret,
				conversationId: secret.conversationId ?? streamConversation,
			};
			if (event.kind !== "request") secretTyped.delete(event.requestId);
			setSecretStore((current) => {
				const same = current.workspace === workspaceKey;
				const items = same ? current.items : [];
				const closed =
					event.kind === "resolved" || event.kind === "cancelled"
						? answeredFrom(
								items.find((item) => item.requestId === event.requestId),
								event.kind === "resolved" ? "saved" : "cancelled",
							)
						: [];
				return {
					workspace: workspaceKey,
					items: applySecretEvent(items, event),
					answered: mergeAnsweredSecrets(same ? current.answered : [], closed),
				};
			});
		},
		[secretTyped],
	);

	const setComposerTextNow = useCallback((value: string): void => {
		composerTextRef.current = value;
		setComposerTextState(value);
	}, []);

	const setAttachmentsNow = useCallback((next: ComposerAttachment[]): void => {
		attachmentsRef.current = next;
		setAttachmentsState(next);
	}, []);

	const applyDraftFromCopies = useCallback((): void => {
		const edit = draftEditRef.current;
		const server = serverDraftRef.current;
		const written = draftWrittenRef.current;
		const shown = shownDraft({ edit, server, written });
		setComposerTextNow(shown.text);
		if (edit === undefined) {
			const local = attachmentsRef.current.filter((item) => item.status !== "ready");
			setAttachmentsNow([...draftAttachmentsToChips(shown.attachments), ...local]);
		}
		if (edit !== undefined) return;
		const serverWins =
			server !== undefined && (server.updatedAt ?? 0) > (written?.updatedAt ?? 0);
		const winning = serverWins ? server : written;
		if (shown.text !== "" || shown.attachments.length > 0) {
			if (winning?.updatedAt !== undefined) setDraftStamp(winning.updatedAt);
		} else {
			setDraftStamp(undefined);
		}
	}, [setAttachmentsNow, setComposerTextNow]);

	const flushPendingDraft = useCallback(
		(keepalive = false): void => {
			if (draftTimerRef.current !== undefined) {
				window.clearTimeout(draftTimerRef.current);
				draftTimerRef.current = undefined;
			}
			const pending = draftPendingRef.current;
			if (pending === null) return;
			draftPendingRef.current = null;
			void desktopBridge()
				.saveDraft(
					pending.workspace,
					pending.conversation,
					pending.text,
					pending.attachments,
					keepalive,
				)
				.then(
					(raw) => {
						if (draftKeyRef.current !== pending.key) return;
						if (draftEditRef.current === pending.edit) {
							draftEditRef.current = undefined;
						}
						const stored = parseDraft(raw);
						draftWrittenRef.current =
							stored === undefined
								? {
										text: pending.text,
										attachments: pending.attachments,
										updatedAt: undefined,
									}
								: {
										text: stored.text,
										attachments: stored.attachments,
										updatedAt: stored.updatedAt,
									};
						applyDraftFromCopies();
					},
					(caught: unknown) => {
						if (draftKeyRef.current === pending.key) {
							setConversationError(errorSentence(caught));
							if (
								draftPendingRef.current === null &&
								composerTextRef.current === pending.text
							) {
								draftPendingRef.current = pending;
							}
						}
					},
				);
		},
		[applyDraftFromCopies],
	);

	const scheduleDraft = useCallback(
		(value: string, list: readonly ComposerAttachment[]): void => {
			const key = keyRef.current;
			if (!enabledRef.current || key === "") return;
			const separator = key.indexOf("\u0000");
			if (separator < 0) return;
			const attachments = readyAttachmentsOf(list);
			const edit: Draft = { text: value, attachments };
			draftEditRef.current = edit;
			const pending: PendingDraft = {
				key,
				workspace: key.slice(0, separator),
				conversation: key.slice(separator + 1),
				text: value,
				attachments,
				edit,
			};
			draftPendingRef.current = pending;
			if (draftTimerRef.current !== undefined) {
				window.clearTimeout(draftTimerRef.current);
			}
			draftTimerRef.current = window.setTimeout(() => {
				draftTimerRef.current = undefined;
				flushPendingDraft();
			}, DRAFT_SETTLE_MS);
		},
		[flushPendingDraft],
	);

	const setComposerText = useCallback(
		(value: string): void => {
			setComposerTextNow(value);
			scheduleDraft(value, attachmentsRef.current);
		},
		[scheduleDraft, setComposerTextNow],
	);

	const attachFiles = useCallback(
		(files: File[]): void => {
			if (!enabledRef.current) return;
			const key = keyRef.current;
			if (key === "") return;
			const separator = key.indexOf("\u0000");
			if (separator < 0) return;
			const ws = key.slice(0, separator);
			const batchRefusal = refuseAttachments(attachmentsRef.current, files);
			const additions: ComposerAttachment[] = [];
			const uploads: { file: File; record: ComposerAttachment }[] = [];
			for (const file of files) {
				const base = {
					key: `att-${++attachmentSeqRef.current}`,
					name: file.name === "" ? "file" : file.name,
					size: file.size,
					mime: file.type,
				};
				const refusal =
					file.size > MAX_ATTACHMENT_BYTES
						? "one file carries 100 MB at most"
						: batchRefusal;
				if (refusal !== undefined) {
					additions.push({
						...base,
						status: "failed",
						error: refusal,
					});
					continue;
				}
				const record: ComposerAttachment = { ...base, status: "uploading" };
				additions.push(record);
				uploads.push({ file, record });
			}
			if (additions.length === 0) return;
			setAttachmentsNow([...attachmentsRef.current, ...additions]);
			for (const { file, record } of uploads) {
				void (async () => {
					try {
						const raw = await desktopBridge().uploadAttachmentFile(ws, file);
						if (keyRef.current !== key) return;
						const current = attachmentsRef.current;
						if (!current.some((item) => item.key === record.key)) return;
						const uploaded: Record<string, unknown> = isRecord(raw) ? raw : {};
						const id = textOf(uploaded.id);
						if (id === undefined || id === "") {
							throw new Error("attachment upload failed");
						}
						const next = current.map((item) =>
							item.key === record.key
								? {
										key: item.key,
										id,
										name: textOf(uploaded.name) ?? record.name,
										size: numberOf(uploaded.size) ?? file.size,
										mime: textOf(uploaded.mime) ?? record.mime,
										status: "ready" as const,
									}
								: item,
						);
						setAttachmentsNow(next);
						scheduleDraft(composerTextRef.current, next);
					} catch (caught) {
						if (keyRef.current !== key) return;
						const current = attachmentsRef.current;
						if (!current.some((item) => item.key === record.key)) return;
						const sentence = errorSentence(caught);
						setConversationError(sentence);
						const next = current.map((item) =>
							item.key === record.key
								? { ...item, status: "failed" as const, error: sentence }
								: item,
						);
						setAttachmentsNow(next);
					}
				})();
			}
		},
		[scheduleDraft, setAttachmentsNow],
	);

	const removeAttachment = useCallback(
		(key: string): void => {
			const removed = attachmentsRef.current.find((item) => item.key === key);
			const next = attachmentsRef.current.filter((item) => item.key !== key);
			setAttachmentsNow(next);
			if (removed?.status === "ready") scheduleDraft(composerTextRef.current, next);
		},
		[scheduleDraft, setAttachmentsNow],
	);

	const nextActionSeq = useCallback((scope: string): number => {
		const value = (actionSeqRef.current[scope] ?? 0) + 1;
		actionSeqRef.current[scope] = value;
		return value;
	}, []);

	const isActionCurrent = useCallback((scope: string, seq: number): boolean => {
		return actionSeqRef.current[scope] === seq;
	}, []);

	const applyParsedState = useCallback(
		(
			parsed: WorkspaceStateView,
			wsName: string,
			preserveSelection: boolean,
			preferredConversationId?: string,
		) => {
			setWorkspace(parsed.workspace);
			setWorkspaces((previous) => mergeResolvedWorkspaces(previous, parsed.workspaces));
			setConversations(parsed.conversations);
			setSecretAdmin(parsed.admin);
			setSecretStore((current) => ({
				workspace: wsName,
				items: hydratePendingSecrets(
					current.workspace === wsName ? current.items : [],
					parsed.pending,
				),
				answered: mergeAnsweredSecrets(
					current.workspace === wsName ? current.answered : [],
					parsed.answeredSecrets,
				),
			}));
			const activeRun = pendingRunRef.current;
			if (activeRun !== null && activeRun.workspace === wsName) {
				const conversation = parsed.conversations.find(
					(item) => item.id === activeRun.conversation,
				);
				if (conversation !== undefined) {
					latestRunningRef.current.set(activeRun.key, conversation.running);
					const next = nextPendingRun(activeRun.state, conversation.running);
					if (next === null) {
						pendingRunRef.current = null;
						setPendingRun(null);
					} else if (next !== activeRun.state) {
						const nextRecord = { ...activeRun, state: next };
						pendingRunRef.current = nextRecord;
						setPendingRun(nextRecord);
					}
				}
			}
			const ids = new Set(parsed.conversations.map((item) => item.id));
			const previous = selectionRef.current;
			let next: { workspace: string; conversation: string } | undefined;
			if (preferredConversationId !== undefined && ids.has(preferredConversationId)) {
				next = { workspace: wsName, conversation: preferredConversationId };
			} else if (
				preserveSelection &&
				previous !== undefined &&
				previous.workspace === wsName &&
				ids.has(previous.conversation)
			) {
				next = previous;
			} else {
				const nextId = initialConversationId(parsed);
				next =
					nextId === undefined ? undefined : { workspace: wsName, conversation: nextId };
			}
			selectionRef.current = next;
			setSelection(next);
			keyRef.current = next === undefined ? "" : `${wsName}\u0000${next.conversation}`;
			const activeMatches =
				parsed.activeConversationId === undefined ||
				(next !== undefined && parsed.activeConversationId === next.conversation);
			if (!activeMatches) return;
			setExtras({
				providers: parsed.providers,
				engines: parsed.engines,
				agent: parsed.agent,
				defaultModel: parsed.defaultModel,
				defaultThinking: parsed.defaultThinking,
				defaultAgent: parsed.defaultAgent,
				agents: parsed.agents,
				inherited: parsed.inherited,
				subagent: parsed.subagent,
				can: parsed.can,
				resolvedAgentName: parsed.resolvedAgentName,
				capabilities: parsed.capabilities,
				sandbox: parsed.sandbox,
				workerUp: parsed.workerUp,
				workerError: parsed.workerError,
				workerPid: parsed.workerPid,
				runStartedAt: parsed.runStartedAt,
				runElapsedMs: parsed.runElapsedMs,
				updateSummary: parsed.updateSummary,
			});
			const draftConversation = parsed.activeConversationId ?? next?.conversation;
			if (draftConversation !== undefined) {
				serverDraftSeqRef.current += 1;
				setServerDraft({
					conversationId: draftConversation,
					draft: parsed.draft,
					seq: serverDraftSeqRef.current,
				});
			}
		},
		[],
	);

	useEffect(() => {
		const key = activeKey;
		if (previousDraftKeyRef.current === key) return;
		flushPendingDraft();
		previousDraftKeyRef.current = key;
		draftKeyRef.current = key;
		draftEditRef.current = undefined;
		draftPendingRef.current = null;
		draftWrittenRef.current = undefined;
		serverDraftRef.current = undefined;
		sendTokenRef.current += 1;
		activeSendKeyRef.current = "";
		setComposerTextNow("");
		setDraftStamp(undefined);
		setAttachmentsNow([]);
		setPendingMessages([]);
		setOptimisticQueued([]);
		setWithdrawnInbox([]);
		setCancellingInbox([]);
		cancellingRef.current.clear();
		setSenders({});
		pendingRunRef.current = null;
		setPendingRun(null);
	}, [activeKey, flushPendingDraft, setAttachmentsNow, setComposerTextNow]);

	useEffect(() => {
		if (!enabled || activeKey === "" || serverDraft === undefined) return;
		if (serverDraft.conversationId !== selectedConversationId) return;
		const draft = serverDraft.draft;
		serverDraftRef.current =
			draft === undefined
				? undefined
				: {
						text: draft.text,
						attachments: draft.attachments,
						updatedAt: draft.updatedAt,
					};
		applyDraftFromCopies();
	}, [activeKey, enabled, selectedConversationId, serverDraft, applyDraftFromCopies]);

	useEffect(() => {
		const leaving = (): void => {
			if (document.visibilityState === "hidden") flushPendingDraft(true);
		};
		const leavingPage = (): void => flushPendingDraft(true);
		document.addEventListener("visibilitychange", leaving);
		window.addEventListener("pagehide", leavingPage);
		return () => {
			document.removeEventListener("visibilitychange", leaving);
			window.removeEventListener("pagehide", leavingPage);
			flushPendingDraft(true);
		};
	}, [flushPendingDraft]);

	useEffect(() => {
		if (!enabled) {
			setSlashCommands([]);
			return;
		}
		let alive = true;
		void desktopBridge()
			.fetchCommands(workspaceName)
			.then(
				(list) => {
					if (alive) setSlashCommands(list);
				},
				() => {
					if (alive) setSlashCommands([]);
				},
			);
		return () => {
			alive = false;
		};
	}, [enabled, gatewayId, workspaceName]);

	useEffect(() => {
		let disposed = false;
		let dispose: (() => void) | undefined;
		void desktopBridge()
			.onOnboardingFinished(() => {
				if (disposed || !enabledRef.current) return;
				const ws = workspaceNameRef.current;
				void desktopBridge()
					.loadWorkspace(ws)
					.then((raw) => {
						if (disposed || ws !== workspaceNameRef.current || !enabledRef.current) {
							return;
						}
						applyParsedState(parseWorkspaceState(raw, ws), ws, true);
						setWorkspaceError(null);
					})
					.catch((caught: unknown) => {
						if (disposed || ws !== workspaceNameRef.current) return;
						setConversationError(errorSentence(caught));
					});
			})
			.then(
				(cleanup) => {
					if (disposed) {
						void cleanup();
						return;
					}
					dispose = cleanup;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, [applyParsedState]);

	useEffect(() => {
		workspaceRequestRef.current += 1;
		conversationRequestRef.current += 1;
		loadingRef.current = null;
		loadingWorkspaceRef.current = false;
		manualReconnectRef.current = null;
		manualDetachRef.current = null;
		setLoadingWorkspace(false);
		const previousGateway = lastGatewayRef.current;
		lastGatewayRef.current = gatewayId;
		const storedWorkspace = readStoredWorkspaceForGateway(gatewayId ?? "");
		const nextWorkspace =
			storedWorkspace !== ""
				? storedWorkspace
				: previousGateway === undefined || previousGateway === gatewayId
					? readActiveWorkspace()
					: "personal";
		setWorkspaceName(nextWorkspace);
		runWatchRef.current.clear();
		setWorkspace(undefined);
		setWorkspaces([]);
		setConversations([]);
		selectionRef.current = undefined;
		setSelection(undefined);
		setExtras(EMPTY_EXTRAS);
		setServerDraft(undefined);
		serverDraftRef.current = undefined;
		draftEditRef.current = undefined;
		draftWrittenRef.current = undefined;
		setRawEntries([]);
		setDocs(undefined);
		setSenders({});
		setAttachmentsNow([]);
		setOptimisticQueued([]);
		setWithdrawnInbox([]);
		setCancellingInbox([]);
		cancellingRef.current.clear();
		setMarksByConversation({});
		sentMarksRef.current.clear();
		setSecretStore({ workspace: "", items: [], answered: [] });
		secretTyped.clear();
		setHasEarlier(false);
		hasEarlierRef.current = false;
		cursorRef.current = undefined;
		setLoadingEarlier(false);
		setWorkspaceError(null);
		setTranscriptError(null);
		setConversationError(null);
		setStreamState("idle");
	}, [enabled, gatewayId, setAttachmentsNow, secretTyped]);

	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		void desktopBridge()
			.listWorkspaces()
			.then((raw) => {
				if (!alive) return;
				const listed = parseWorkspaceList(raw);
				if (listed.length === 0) return;
				const previousName = workspaceNameRef.current;
				const selectedName = workspaceNameAfterListing(listed, previousName);
				if (selectedName !== previousName) {
					workspaceNameRef.current = selectedName;
					setWorkspaceName(selectedName);
				}
				const selectedLoading = loadingWorkspaceRef.current;
				setWorkspaces((previous) =>
					mergeWorkspaceLists(previous, listed, selectedName, selectedLoading),
				);
				if (!selectedLoading) return;
				const target = listed.find((item) => item.name === selectedName);
				if (target === undefined) return;
				setWorkspace((previous) => {
					if (previous?.name !== selectedName) return previous;
					return {
						...target,
						status: "opening",
						running: false,
						stage:
							previous.stage ??
							(target.status === "opening" ? target.stage : undefined),
						error: undefined,
					};
				});
			})
			.catch(() => {
				// The workspace load carries the failure; the list is a fast first paint.
			});
		return () => {
			alive = false;
		};
	}, [enabled, gatewayId]);

	useEffect(() => {
		if (!enabled) return;
		const requestId = ++workspaceRequestRef.current;
		let cancelled = false;
		let settled = false;
		let pollTimer: number | undefined;
		loadingWorkspaceRef.current = true;
		setLoadingWorkspace(true);
		setWorkspace((previous) =>
			openingWorkspace(
				workspaceName,
				workspacesRef.current.find((item) => item.name === workspaceName) ??
					(previous?.name === workspaceName ? previous : undefined),
			),
		);
		setWorkspaces((previous) =>
			previous.map((item) =>
				item.name === workspaceName ? markWorkspaceOpening(item) : item,
			),
		);
		setConversations([]);
		selectionRef.current = undefined;
		setSelection(undefined);
		setExtras(EMPTY_EXTRAS);
		setServerDraft(undefined);
		setRawEntries([]);
		setDocs(undefined);
		setSenders({});
		setAttachmentsNow([]);
		setOptimisticQueued([]);
		setWithdrawnInbox([]);
		setCancellingInbox([]);
		cancellingRef.current.clear();
		setHasEarlier(false);
		hasEarlierRef.current = false;
		cursorRef.current = undefined;
		setLoadingEarlier(false);
		loadingRef.current = null;
		setWorkspaceError(null);
		setTranscriptError(null);
		setConversationError(null);
		setStreamState("idle");

		const applyStatus = (status: WorkspaceStatusInfo) => {
			setWorkspace((previous) =>
				previous?.name === workspaceName
					? applyWorkspaceStatus(previous, status)
					: previous,
			);
			setWorkspaces((previous) =>
				previous.map((item) =>
					item.name === workspaceName ? applyWorkspaceStatus(item, status) : item,
				),
			);
		};

		let pollInFlight = false;
		const poll = async () => {
			if (cancelled || settled || pollInFlight) return;
			pollInFlight = true;
			try {
				const raw = await desktopBridge().loadWorkspaceStatus(workspaceName);
				if (!cancelled && !settled && requestId === workspaceRequestRef.current) {
					applyStatus(parseWorkspaceStatus(raw));
				}
			} catch {
				// Polling is advisory; the state load decides the outcome and shows errors.
			} finally {
				pollInFlight = false;
				if (!cancelled && !settled) {
					pollTimer = window.setTimeout(() => {
						void poll();
					}, 300);
				}
			}
		};

		void poll();
		void desktopBridge()
			.loadWorkspace(workspaceName)
			.then((raw) => {
				if (cancelled || requestId !== workspaceRequestRef.current) return;
				settled = true;
				if (pollTimer !== undefined) {
					window.clearTimeout(pollTimer);
					pollTimer = undefined;
				}
				const parsed = parseWorkspaceState(raw, workspaceName);
				const storedConversation = readStoredSession(gatewayId ?? "", workspaceName);
				applyParsedState(parsed, workspaceName, false, storedConversation);
				loadingWorkspaceRef.current = false;
				setLoadingWorkspace(false);
				setWorkspaceError(null);
			})
			.catch((error: unknown) => {
				if (cancelled || requestId !== workspaceRequestRef.current) return;
				settled = true;
				if (pollTimer !== undefined) {
					window.clearTimeout(pollTimer);
					pollTimer = undefined;
				}
				const message = errorSentence(error);
				const failed: WorkspaceStatusInfo = {
					status: "failed",
					stage: undefined,
					error: message,
				};
				setWorkspace((previous) => {
					const base =
						previous?.name === workspaceName
							? previous
							: openingWorkspace(
									workspaceName,
									workspacesRef.current.find(
										(item) => item.name === workspaceName,
									),
								);
					return applyWorkspaceStatus(base, failed);
				});
				setWorkspaces((previous) =>
					previous.map((item) =>
						item.name === workspaceName ? applyWorkspaceStatus(item, failed) : item,
					),
				);
				setWorkspaceError(message);
				loadingWorkspaceRef.current = false;
				setLoadingWorkspace(false);
			});
		return () => {
			cancelled = true;
			settled = true;
			if (pollTimer !== undefined) window.clearTimeout(pollTimer);
		};
	}, [enabled, gatewayId, workspaceName, workspaceReload, applyParsedState, setAttachmentsNow]);

	useEffect(() => {
		if (!enabled || selectedConversationId === undefined) return;
		const streamWorkspace = workspaceName;
		const streamConversation = selectedConversationId;
		const key = `${streamWorkspace}\u0000${streamConversation}`;
		let cancelled = false;
		let receivedFrame = false;
		let dispose: (() => Promise<void> | void) | undefined;
		let retryTimer: number | undefined;
		let retryIndex = 0;
		let generation = 0;
		let subscribing = false;
		setRawEntries([]);
		setDocs(undefined);
		setSenders({});
		setHasEarlier(false);
		hasEarlierRef.current = false;
		cursorRef.current = undefined;
		setLoadingEarlier(false);
		loadingRef.current = null;
		setTranscriptError(null);
		setStreamState("idle");

		function clearRetryTimer(): void {
			if (retryTimer !== undefined) {
				window.clearTimeout(retryTimer);
				retryTimer = undefined;
			}
		}

		function disposeCurrent(): void {
			const active = dispose;
			dispose = undefined;
			if (active !== undefined) {
				void Promise.resolve(active()).catch(() => undefined);
			}
		}

		function applyState(rawState: unknown): void {
			const parsed = parseWorkspaceState(rawState, streamWorkspace);
			applyParsedState(parsed, streamWorkspace, true);
		}

		function scheduleRetry(): void {
			if (cancelled || retryTimer !== undefined) return;
			const delays = [1000, 2000, 4000, 5000];
			const delay = delays[Math.min(retryIndex, delays.length - 1)]!;
			retryIndex += 1;
			retryTimer = window.setTimeout(() => {
				retryTimer = undefined;
				void connect();
			}, delay);
		}

		function handleDisconnect(message: string | null, token: number): void {
			if (cancelled || token !== generation || keyRef.current !== key) return;
			if (message !== null) setTranscriptError(message);
			else setTranscriptError((previous) => previous ?? "Disconnected");
			setStreamState("reconnecting");
			generation += 1;
			disposeCurrent();
			scheduleRetry();
		}

		function handleEvent(event: GatewayEvent, token: number): void {
			if (cancelled || token !== generation || keyRef.current !== key) return;
			switch (event.kind) {
				case "secret": {
					receiveSecret(streamWorkspace, streamConversation, event.data);
					break;
				}
				case "state": {
					if (
						isRecord(event.data) &&
						typeof event.data.error === "string" &&
						!isRecord(event.data.workspace) &&
						!Array.isArray(event.data.conversations)
					) {
						handleDisconnect(event.data.error, token);
						break;
					}
					applyState(event.data);
					retryIndex = 0;
					clearRetryTimer();
					setTranscriptError(null);
					setStreamState("open");
					break;
				}
				case "frame": {
					if (isRecord(event.data) && event.data.type === "secret") {
						receiveSecret(streamWorkspace, streamConversation, event.data);
						break;
					}
					const frame = parseFrameData(event.data);
					if (
						frame.conversationId !== undefined &&
						frame.conversationId !== streamConversation
					) {
						break;
					}
					const claims = claimLandedMarks(
						sentMarksRef.current,
						frame.docs,
						frame.entries,
					);
					if (Object.keys(claims).length > 0) {
						setMarksByConversation((current) => ({
							...current,
							[streamConversation]: {
								...(current[streamConversation] ?? {}),
								...claims,
							},
						}));
					}
					if (!receivedFrame) {
						receivedFrame = true;
						const frameHasEarlier = frame.before !== undefined;
						hasEarlierRef.current = frameHasEarlier;
						setHasEarlier(frameHasEarlier);
						const oldest = frame.entries[0];
						const frameCursor = oldest !== undefined ? String(oldest.id) : frame.before;
						cursorRef.current = frameCursor;
					} else if (frame.before !== undefined && !hasEarlierRef.current) {
						// A conversation that grows past the newest window starts sending an
						// earlier cursor; the first frame had none.
						const oldest = frame.entries[0];
						cursorRef.current = oldest !== undefined ? String(oldest.id) : frame.before;
						hasEarlierRef.current = true;
						setHasEarlier(true);
					}
					setRawEntries((previous) => mergeEntries(previous, frame.entries));
					setDocs(frame.docs);
					setSenders(frame.senders);
					retryIndex = 0;
					clearRetryTimer();
					setTranscriptError(null);
					setStreamState("open");
					break;
				}
				case "error":
					handleDisconnect(eventError(event.data), token);
					break;
				case "closed":
					handleDisconnect(null, token);
					break;
				case "ping":
					retryIndex = 0;
					clearRetryTimer();
					setTranscriptError(null);
					setStreamState("open");
					break;
			}
		}

		async function connect(): Promise<void> {
			if (cancelled || subscribing) return;
			clearRetryTimer();
			subscribing = true;
			const token = ++generation;
			const old = dispose;
			dispose = undefined;
			if (old !== undefined) {
				try {
					await Promise.resolve(old());
				} catch {
					// The previous stream may already have closed.
				}
			}
			if (cancelled || token !== generation) {
				subscribing = false;
				return;
			}
			try {
				const unsubscribe = await desktopBridge().subscribeGateway(
					streamWorkspace,
					streamConversation,
					true,
					(event) => handleEvent(event, token),
				);
				subscribing = false;
				if (cancelled || token !== generation) {
					void Promise.resolve(unsubscribe()).catch(() => undefined);
					return;
				}
				dispose = unsubscribe;
			} catch (error) {
				subscribing = false;
				if (cancelled || token !== generation) return;
				setTranscriptError(errorSentence(error));
				setStreamState("reconnecting");
				scheduleRetry();
			}
		}

		manualReconnectRef.current = () => {
			if (cancelled) return;
			clearRetryTimer();
			retryIndex = 0;
			generation += 1;
			subscribing = false;
			void connect();
		};
		manualDetachRef.current = () => {
			if (cancelled) return;
			clearRetryTimer();
			generation += 1;
			subscribing = false;
			disposeCurrent();
			setStreamState("disconnected");
		};
		void connect();

		return () => {
			cancelled = true;
			generation += 1;
			clearRetryTimer();
			manualReconnectRef.current = null;
			manualDetachRef.current = null;
			disposeCurrent();
		};
	}, [
		enabled,
		gatewayId,
		workspaceName,
		selectedConversationId,
		applyParsedState,
		receiveSecret,
	]);

	const refreshWorkspaceState = useCallback(
		async (wsName: string, expectedKey?: string): Promise<boolean> => {
			if (!enabledRef.current) return false;
			try {
				const raw = await desktopBridge().loadWorkspace(wsName);
				if (wsName !== workspaceNameRef.current) return false;
				if (expectedKey !== undefined && keyRef.current !== expectedKey) return false;
				const parsed = parseWorkspaceState(raw, wsName);
				applyParsedState(parsed, wsName, true);
				setWorkspaceError(null);
				return true;
			} catch (caught) {
				if (
					wsName === workspaceNameRef.current &&
					(expectedKey === undefined || keyRef.current === expectedKey)
				) {
					setConversationError(errorSentence(caught));
				}
				return false;
			}
		},
		[applyParsedState],
	);

	const refreshWorkspaceStateRef = useRef(refreshWorkspaceState);
	refreshWorkspaceStateRef.current = refreshWorkspaceState;

	useEffect(() => {
		if (!enabled) return;
		let disposed = false;
		let dispose: (() => void) | undefined;
		let suspended = false;
		const failUploads = (): void => {
			if (!attachmentsRef.current.some((item) => item.status === "uploading")) return;
			setAttachmentsNow(
				attachmentsRef.current.map((item) =>
					item.status === "uploading"
						? {
								...item,
								status: "failed" as const,
								error: "Upload paused in background",
							}
						: item,
				),
			);
		};
		const reactivate = (): void => {
			manualReconnectRef.current?.();
			const ws = workspaceNameRef.current;
			if (ws !== "") void refreshWorkspaceStateRef.current(ws);
		};
		void desktopBridge()
			.onLifecycle((event) => {
				if (disposed) return;
				if (event.kind === "background") {
					suspended = true;
					flushPendingDraft(true);
					failUploads();
					manualDetachRef.current?.();
					return;
				}
				if (event.kind === "network") {
					if (!event.online) {
						suspended = true;
						manualDetachRef.current?.();
						return;
					}
					suspended = false;
					reactivate();
					return;
				}
				if (event.kind === "foreground" || event.kind === "resume") {
					if (!suspended) return;
					suspended = false;
					reactivate();
				}
			})
			.then(
				(cleanup) => {
					if (disposed) {
						void cleanup();
						return;
					}
					dispose = cleanup;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, [enabled, gatewayId, flushPendingDraft, refreshWorkspaceState, setAttachmentsNow]);

	const applyMutationState = useCallback(
		(raw: unknown, wsName: string, preferredConversationId?: string): WorkspaceStateView => {
			const parsed = parseWorkspaceState(raw, wsName);
			applyParsedState(parsed, wsName, true, preferredConversationId);
			return parsed;
		},
		[applyParsedState],
	);

	const loadEarlier = useCallback(async () => {
		if (!enabled || selectedConversationId === undefined) return;
		const key = `${workspaceName}\u0000${selectedConversationId}`;
		if (keyRef.current !== key) return;
		const currentCursor = cursorRef.current;
		if (!hasEarlierRef.current || currentCursor === undefined) return;
		if (loadingRef.current === key) return;
		loadingRef.current = key;
		setLoadingEarlier(true);
		try {
			const page = await desktopBridge().loadEntries(
				workspaceName,
				selectedConversationId,
				currentCursor,
				50,
			);
			if (keyRef.current !== key) return;
			const older = parseEntries(page.entries);
			if (older.length > 0) {
				setRawEntries((previous) => mergeEntries(previous, older));
			}
			const next = page.hasMore
				? (page.next ?? (older[0] !== undefined ? String(older[0].id) : undefined))
				: undefined;
			if (page.hasMore && next !== undefined && next !== currentCursor) {
				cursorRef.current = next;
				hasEarlierRef.current = true;
				setHasEarlier(true);
			} else {
				cursorRef.current = undefined;
				hasEarlierRef.current = false;
				setHasEarlier(false);
			}
		} catch (error) {
			if (keyRef.current === key) setTranscriptError(errorSentence(error));
		} finally {
			if (loadingRef.current === key) loadingRef.current = null;
			if (keyRef.current === key) setLoadingEarlier(false);
		}
	}, [enabled, workspaceName, selectedConversationId]);

	const selectedConversation =
		selectedConversationId === undefined
			? undefined
			: conversations.find((item) => item.id === selectedConversationId);
	const optimisticRunning = pendingRun !== null && pendingRun.key === activeKey;
	const running = selectedConversation?.running === true || optimisticRunning;
	runningRef.current = running;
	const committedEntries = useMemo(
		() =>
			toTranscript(
				{
					entries: rawEntries,
					...(docs === undefined ? {} : { docs }),
				},
				{
					running,
					senders,
					conversations: conversations.map((item) => ({
						id: item.id,
						title: item.title,
					})),
					...(selectedConversationId === undefined
						? {}
						: {
								marks: marksByConversation[selectedConversationId],
							}),
				},
			),
		[
			rawEntries,
			docs,
			running,
			senders,
			conversations,
			selectedConversationId,
			marksByConversation,
		],
	);
	const activePending = useMemo(
		() =>
			prunePendingEntries(
				pendingMessages.filter((item) => item.key === activeKey),
				committedEntries,
			),
		[pendingMessages, activeKey, committedEntries],
	);
	useEffect(() => {
		if (pendingMessages.length === 0) return;
		const remaining = prunePendingEntries(pendingMessages, committedEntries);
		if (remaining.length !== pendingMessages.length) setPendingMessages(remaining);
	}, [committedEntries, pendingMessages]);
	const inboxItems = useMemo(() => inboxItemsFromDocs(docs), [docs]);
	const activeOptimisticQueued = useMemo(
		() => optimisticQueued.filter((item) => item.key === activeKey),
		[optimisticQueued, activeKey],
	);
	useEffect(() => {
		if (optimisticQueued.length === 0) return;
		const active = optimisticQueued.filter((item) => item.key === activeKey);
		const remaining = pruneOptimisticQueued(active, inboxItems, committedEntries);
		if (remaining.length !== active.length || optimisticQueued.length !== active.length) {
			setOptimisticQueued(remaining);
		}
	}, [optimisticQueued, activeKey, inboxItems, committedEntries]);
	const queuedRows = useMemo(() => {
		const merged = mergeQueuedRows(inboxItems, activeOptimisticQueued, withdrawnInbox);
		return merged.rows.map((row) => ({
			...row,
			...(row.submissionId !== undefined && cancellingInbox.includes(row.submissionId)
				? { cancelling: true }
				: {}),
		}));
	}, [inboxItems, activeOptimisticQueued, withdrawnInbox, cancellingInbox]);
	const entries = useMemo(
		() => [...committedEntries, ...activePending.map(pendingUserEntry)],
		[committedEntries, activePending],
	);
	const runBaseline =
		pendingRun !== null && pendingRun.key === activeKey ? pendingRun.baseline : [];
	const hasRunOutput = committedEntries.some((entry) => {
		if (entry.kind === "assistant") {
			return entry.live === true || !runBaseline.includes(entry.id);
		}
		if (entry.kind === "tool") {
			return entry.block.status === "running" || !runBaseline.includes(entry.id);
		}
		return false;
	});
	const working = running && !hasRunOutput;
	const [seen, setSeen] = useState<Record<string, string>>(() => {
		try {
			const raw = window.localStorage.getItem("acornd.seen");
			const parsed: unknown = raw === null ? {} : JSON.parse(raw);
			if (typeof parsed !== "object" || parsed === null) return {};
			const out: Record<string, string> = {};
			for (const [key, value] of Object.entries(parsed)) {
				if (typeof value === "string") out[key] = value;
			}
			return out;
		} catch {
			return {};
		}
	});
	useEffect(() => {
		const current = conversations.find((item) => item.id === selectedConversationId);
		if (current === undefined || current.lastEntryId === undefined) return;
		if (seen[current.id] === current.lastEntryId) return;
		const next = { ...seen, [current.id]: current.lastEntryId };
		setSeen(next);
		try {
			window.localStorage.setItem("acornd.seen", JSON.stringify(next));
		} catch {
			// Seen marks are local; a blocked storage leaves them in memory for this page.
		}
	}, [conversations, selectedConversationId, seen]);
	const displayConversations = useMemo(() => {
		return conversations.map((item) => {
			const runningNow =
				item.running || (optimisticRunning && item.id === selectedConversationId);
			const unread =
				!item.hidden &&
				item.id !== selectedConversationId &&
				item.lastEntryId !== undefined &&
				seen[item.id] !== item.lastEntryId;
			return { ...item, running: runningNow, unread };
		});
	}, [conversations, optimisticRunning, selectedConversationId, seen]);

	const notifyScopeRef = useRef("");
	useEffect(() => {
		if (desktopBridge().kind !== "tauri") return;
		const watch = runWatchRef.current;
		const scope = `${gatewayId ?? ""}\u0000${workspaceName}`;
		if (notifyScopeRef.current !== scope) {
			notifyScopeRef.current = scope;
			watch.clear();
			return;
		}
		const prefix = `${scope}\u0000`;
		const now = Date.now();
		const startOf = (conversation: ConversationInfo): number | undefined => {
			if (conversation.id === selectedConversationId) {
				const extraStart = extras.runStartedAt;
				if (extraStart !== undefined && Number.isFinite(extraStart) && extraStart > 0) {
					return extraStart > 1e11 ? extraStart : extraStart * 1000;
				}
				const liveStart = docs?.["pi.live"]?.run?.startedAt;
				if (liveStart !== undefined && Number.isFinite(liveStart) && liveStart > 0) {
					return liveStart > 1e11 ? liveStart : liveStart * 1000;
				}
			}
			return undefined;
		};
		for (const conversation of conversations) {
			const key = prefix + conversation.id;
			const previous = watch.get(key);
			const secrets = queuedSecretIds(pendingSecrets, conversation.id);
			if (previous === undefined) {
				watch.set(key, {
					running: conversation.running,
					runsFailed: conversation.runsFailed,
					startedAt: conversation.running ? (startOf(conversation) ?? now) : undefined,
					secrets,
				});
				continue;
			}
			if (!previous.running && conversation.running) {
				watch.set(key, {
					running: true,
					runsFailed: conversation.runsFailed,
					startedAt: startOf(conversation) ?? now,
					secrets,
				});
				continue;
			}
			if (previous.running && !conversation.running) {
				const isSelected = conversation.id === selectedConversationId;
				// A queued request has its own "Needs a secret" notification.
				const hasSecretRequest = pendingSecrets.some(
					(item) => item.conversationId === conversation.id && item.queued !== true,
				);
				const notice = runFinishedNotice({
					workspace: workspaceName,
					conversation: conversation.id,
					sessionTitle: conversation.title,
					previousRunsFailed: previous.runsFailed,
					currentRunsFailed: conversation.runsFailed,
					entries: isSelected ? entries : [],
					hasSecretRequest,
					startedAt: previous.startedAt,
					now,
				});
				watch.set(key, {
					running: false,
					runsFailed: conversation.runsFailed,
					startedAt: undefined,
					secrets,
				});
				// A run that ended by queuing a request is not announced a second time.
				if ([...secrets].some((id) => !previous.secrets.has(id))) continue;
				void desktopBridge()
					.notifyRunFinished(notice)
					.catch(() => undefined);
				continue;
			}
			previous.running = conversation.running;
			previous.runsFailed = conversation.runsFailed;
		}
	}, [
		conversations,
		entries,
		pendingSecrets,
		selectedConversationId,
		gatewayId,
		workspaceName,
		extras.runStartedAt,
		docs,
	]);

	const selectWorkspace = useCallback(
		(name: string) => {
			if (name === workspaceName) {
				setWorkspaceReload((value) => value + 1);
				return;
			}
			workspaceRequestRef.current += 1;
			conversationRequestRef.current += 1;
			const known = workspacesRef.current.find((item) => item.name === name);
			loadingWorkspaceRef.current = true;
			setLoadingWorkspace(true);
			setWorkspaceName(name);
			setWorkspace(openingWorkspace(name, known));
			setWorkspaces((previous) =>
				previous.map((item) => (item.name === name ? markWorkspaceOpening(item) : item)),
			);
			setConversations([]);
			selectionRef.current = undefined;
			setSelection(undefined);
			setExtras(EMPTY_EXTRAS);
			setServerDraft(undefined);
			setRawEntries([]);
			setDocs(undefined);
			setSenders({});
			setAttachmentsNow([]);
			setOptimisticQueued([]);
			setWithdrawnInbox([]);
			setCancellingInbox([]);
			cancellingRef.current.clear();
			setHasEarlier(false);
			hasEarlierRef.current = false;
			cursorRef.current = undefined;
			setLoadingEarlier(false);
			loadingRef.current = null;
			setWorkspaceError(null);
			setTranscriptError(null);
			setConversationError(null);
			setStreamState("idle");
		},
		[workspaceName, setAttachmentsNow],
	);

	const selectConversation = useCallback(
		(id: string) => {
			const ws = workspaceName;
			const key = `${ws}\u0000${id}`;
			setSecretJump(undefined);
			// Choosing the open conversation again must keep what is on screen: its stream does
			// not reconnect, so a cleared transcript would stay empty.
			const current = selectionRef.current;
			if (current?.workspace === ws && current.conversation === id) {
				setConversationError(null);
				return;
			}
			const requestId = ++conversationRequestRef.current;
			keyRef.current = key;
			selectionRef.current = { workspace: ws, conversation: id };
			setSelection({ workspace: ws, conversation: id });
			setConversationError(null);
			setRawEntries([]);
			setDocs(undefined);
			setSenders({});
			setAttachmentsNow([]);
			setOptimisticQueued([]);
			setWithdrawnInbox([]);
			setCancellingInbox([]);
			cancellingRef.current.clear();
			setHasEarlier(false);
			hasEarlierRef.current = false;
			cursorRef.current = undefined;
			setLoadingEarlier(false);
			loadingRef.current = null;
			setTranscriptError(null);
			setStreamState("idle");
			if (!enabled) return;
			void desktopBridge()
				.selectConversation(ws, id)
				.then((raw) => {
					if (
						requestId !== conversationRequestRef.current ||
						ws !== workspaceNameRef.current ||
						keyRef.current !== key
					) {
						return;
					}
					const parsed = parseWorkspaceState(raw, ws);
					applyParsedState(parsed, ws, true, id);
				})
				.catch((caught: unknown) => {
					if (
						requestId !== conversationRequestRef.current ||
						ws !== workspaceNameRef.current ||
						keyRef.current !== key
					) {
						return;
					}
					setConversationError(errorSentence(caught));
				});
		},
		[enabled, workspaceName, applyParsedState, setAttachmentsNow],
	);

	const newConversation = useCallback(async (): Promise<boolean> => {
		if (!enabledRef.current) return false;
		const ws = workspaceName;
		const requestId = ++conversationRequestRef.current;
		setConversationError(null);
		try {
			const raw = await desktopBridge().createConversation(ws);
			if (requestId !== conversationRequestRef.current || ws !== workspaceNameRef.current) {
				return false;
			}
			const parsed = parseWorkspaceState(raw, ws);
			const previousIds = new Set(conversationsRef.current.map((item) => item.id));
			const createdId =
				parsed.activeConversationId ??
				parsed.conversations.find((item) => !previousIds.has(item.id))?.id ??
				parsed.conversations[0]?.id;
			if (createdId !== undefined) keyRef.current = `${ws}\u0000${createdId}`;
			applyParsedState(parsed, ws, false, createdId);
			setRawEntries([]);
			setDocs(undefined);
			setSenders({});
			setAttachmentsNow([]);
			setOptimisticQueued([]);
			setWithdrawnInbox([]);
			setCancellingInbox([]);
			cancellingRef.current.clear();
			setHasEarlier(false);
			hasEarlierRef.current = false;
			cursorRef.current = undefined;
			setLoadingEarlier(false);
			loadingRef.current = null;
			setTranscriptError(null);
			setStreamState("idle");
			return true;
		} catch (caught) {
			if (requestId === conversationRequestRef.current && ws === workspaceNameRef.current) {
				setConversationError(errorSentence(caught));
			}
			return false;
		}
	}, [workspaceName, applyParsedState, setAttachmentsNow]);

	const renameConversation = useCallback(
		async (conversationId: string, title: string): Promise<boolean> => {
			if (!enabledRef.current) return false;
			const ws = workspaceNameRef.current;
			const trimmed = title.trim();
			if (trimmed === "") {
				setConversationError("title is required");
				return false;
			}
			const scope = `${ws}/${conversationId}`;
			const seq = nextActionSeq(scope);
			try {
				const raw = await desktopBridge().renameConversation(ws, conversationId, trimmed);
				if (
					!enabledRef.current ||
					ws !== workspaceNameRef.current ||
					!isActionCurrent(scope, seq)
				) {
					return false;
				}
				applyMutationState(raw, ws);
				return true;
			} catch (caught) {
				if (
					enabledRef.current &&
					ws === workspaceNameRef.current &&
					isActionCurrent(scope, seq)
				) {
					setConversationError(errorSentence(caught));
				}
				return false;
			}
		},
		[applyMutationState, isActionCurrent, nextActionSeq],
	);

	const hideConversation = useCallback(
		async (conversationId: string, hidden: boolean): Promise<boolean> => {
			if (!enabledRef.current) return false;
			const ws = workspaceNameRef.current;
			const scope = `${ws}/${conversationId}`;
			const seq = nextActionSeq(scope);
			try {
				const raw = await desktopBridge().hideConversation(ws, conversationId, hidden);
				if (
					!enabledRef.current ||
					ws !== workspaceNameRef.current ||
					!isActionCurrent(scope, seq)
				) {
					return false;
				}
				const parsed = parseWorkspaceState(raw, ws);
				const current =
					selectionRef.current?.workspace === ws
						? selectionRef.current.conversation
						: undefined;
				let preferred: string | undefined;
				if (hidden && current === conversationId) {
					const ids = new Set(parsed.conversations.map((item) => item.id));
					const active = parsed.activeConversationId;
					if (active !== undefined && active !== conversationId && ids.has(active)) {
						preferred = active;
					} else {
						preferred = parsed.conversations.find((item) => !item.hidden)?.id;
					}
				}
				applyParsedState(parsed, ws, true, preferred);
				return true;
			} catch (caught) {
				if (
					enabledRef.current &&
					ws === workspaceNameRef.current &&
					isActionCurrent(scope, seq)
				) {
					setConversationError(errorSentence(caught));
				}
				return false;
			}
		},
		[applyParsedState, isActionCurrent, nextActionSeq],
	);

	const forkConversation = useCallback(
		async (at: string): Promise<boolean> => {
			if (!enabledRef.current) return false;
			const ws = workspaceNameRef.current;
			const conversation = selectedConversationIdRef.current;
			if (conversation === undefined) return false;
			const scope = `${ws}/${conversation}`;
			const seq = nextActionSeq(scope);
			const capturedKey = keyRef.current;
			const previousIds = new Set(conversationsRef.current.map((item) => item.id));
			try {
				const raw = await desktopBridge().forkConversation(ws, conversation, at);
				if (
					!enabledRef.current ||
					ws !== workspaceNameRef.current ||
					!isActionCurrent(scope, seq)
				) {
					return false;
				}
				const parsed = parseWorkspaceState(raw, ws);
				const parsedIds = new Set(parsed.conversations.map((item) => item.id));
				const newId = parsed.conversations.find((item) => !previousIds.has(item.id))?.id;
				const active = parsed.activeConversationId;
				let preferred: string | undefined;
				if (keyRef.current === capturedKey) {
					if (active !== undefined && parsedIds.has(active) && active !== conversation) {
						preferred = active;
					} else if (newId !== undefined) {
						preferred = newId;
					}
				}
				applyParsedState(parsed, ws, true, preferred);
				return true;
			} catch (caught) {
				if (
					enabledRef.current &&
					ws === workspaceNameRef.current &&
					isActionCurrent(scope, seq)
				) {
					setConversationError(errorSentence(caught));
				}
				return false;
			}
		},
		[applyParsedState, isActionCurrent, nextActionSeq],
	);

	const compactPreview = useCallback(async (conversationId: string): Promise<CompactPreview> => {
		if (!enabledRef.current) throw new Error("not connected");
		const ws = workspaceNameRef.current;
		const raw = await desktopBridge().compactPreview(ws, conversationId);
		return parseCompactPreview(raw);
	}, []);

	const compactConversation = useCallback(
		async (conversationId: string): Promise<void> => {
			if (!enabledRef.current) throw new Error("not connected");
			const ws = workspaceNameRef.current;
			const scope = `${ws}/${conversationId}`;
			const seq = nextActionSeq(scope);
			try {
				const raw = await desktopBridge().compactConversation(ws, conversationId);
				if (
					!enabledRef.current ||
					ws !== workspaceNameRef.current ||
					!isActionCurrent(scope, seq)
				) {
					return;
				}
				applyMutationState(raw, ws);
			} catch (caught) {
				if (
					enabledRef.current &&
					ws === workspaceNameRef.current &&
					isActionCurrent(scope, seq)
				) {
					throw new Error(errorSentence(caught));
				}
			}
		},
		[applyMutationState, isActionCurrent, nextActionSeq],
	);

	const setConversationAgent = useCallback(
		async (change: ConversationAgentChange): Promise<boolean> => {
			if (!enabledRef.current) return false;
			const ws = workspaceNameRef.current;
			const conversation = selectedConversationIdRef.current;
			if (conversation === undefined) return false;
			const scope = `${ws}/${conversation}`;
			const seq = nextActionSeq(scope);
			const normalized: ConversationAgentChange = {
				provider: change.provider ?? null,
				modelId: change.modelId ?? null,
				thinkingLevel: change.thinkingLevel ?? null,
				definition: change.definition ?? null,
			};
			try {
				const raw = await desktopBridge().setConversationAgent(
					ws,
					conversation,
					normalized,
				);
				if (
					!enabledRef.current ||
					ws !== workspaceNameRef.current ||
					!isActionCurrent(scope, seq)
				) {
					return false;
				}
				applyMutationState(raw, ws);
				return true;
			} catch (caught) {
				if (
					enabledRef.current &&
					ws === workspaceNameRef.current &&
					isActionCurrent(scope, seq)
				) {
					setConversationError(errorSentence(caught));
				}
				return false;
			}
		},
		[applyMutationState, isActionCurrent, nextActionSeq],
	);

	const cancelQueued = useCallback(async (submissionId: string): Promise<boolean> => {
		if (!enabledRef.current || cancellingRef.current.has(submissionId)) return false;
		const ws = workspaceNameRef.current;
		const conversation = selectedConversationIdRef.current;
		if (conversation === undefined) return false;
		const key = `${ws}\u0000${conversation}`;
		cancellingRef.current.add(submissionId);
		setCancellingInbox((previous) =>
			previous.includes(submissionId) ? previous : [...previous, submissionId],
		);
		try {
			await desktopBridge().withdrawSubmission(ws, conversation, submissionId);
			if (ws === workspaceNameRef.current && keyRef.current === key) {
				setWithdrawnInbox((previous) =>
					previous.includes(submissionId) ? previous : [...previous, submissionId],
				);
			}
			return true;
		} catch (caught) {
			if (ws === workspaceNameRef.current && keyRef.current === key) {
				setConversationError(errorSentence(caught));
			}
			return false;
		} finally {
			cancellingRef.current.delete(submissionId);
			setCancellingInbox((previous) => previous.filter((item) => item !== submissionId));
		}
	}, []);

	const sendMessage = useCallback(
		async (text: string, whenBusy?: QueuedMode | null): Promise<boolean> => {
			if (!enabledRef.current || sendPendingRef.current) return false;
			const currentAttachments = attachmentsRef.current;
			if (currentAttachments.some((item) => item.status === "uploading")) return false;
			const ready = readyAttachmentsOf(currentAttachments);
			const words = text.trim();
			if (words === "" && ready.length === 0) return false;
			const ws = workspaceNameRef.current;
			const conversation = selectedConversationIdRef.current;
			if (conversation === undefined) return false;
			const key = `${ws}\u0000${conversation}`;
			const originalText = composerTextRef.current !== "" ? composerTextRef.current : text;
			const previousAttachments = [...currentAttachments];
			const previousStamp = draftStampRef.current;
			const pendingId = `pending-${++pendingSeqRef.current}`;
			const baseline = rawEntriesRef.current.map((entry) => String(entry.id));
			const token = ++sendTokenRef.current;
			const requestedMode = whenBusy === "followUp" || whenBusy === "steer" ? whenBusy : null;
			const mode: QueuedMode | null =
				requestedMode ?? (runningRef.current ? "followUp" : null);
			const attachmentIds = ready.map((attachment) => attachment.id);
			activeSendKeyRef.current = key;
			sendPendingRef.current = true;
			setConversationError(null);
			if (mode !== null) {
				sentMarksRef.current.set(words, mode);
				const optimistic: OptimisticQueuedRecord = {
					id: pendingId,
					key,
					workspace: ws,
					conversation,
					text: words,
					mode,
					baseline,
				};
				setOptimisticQueued((previous) => [...previous, optimistic]);
			} else {
				setPendingMessages((previous) => [
					...previous,
					{
						id: pendingId,
						text: words,
						queued: false,
						baseline,
						key,
						workspace: ws,
						conversation,
					},
				]);
			}
			if (draftTimerRef.current !== undefined) {
				window.clearTimeout(draftTimerRef.current);
				draftTimerRef.current = undefined;
			}
			draftPendingRef.current = null;
			draftEditRef.current = undefined;
			setComposerTextNow("");
			setAttachmentsNow([]);
			setDraftStamp(undefined);
			try {
				await desktopBridge().sendMessage(
					ws,
					conversation,
					words,
					requestedMode,
					attachmentIds,
				);
				if (ws !== workspaceNameRef.current || keyRef.current !== key) {
					return true;
				}
				if (token !== sendTokenRef.current) {
					return false;
				}
				const sentAt = Date.now();
				draftEditRef.current = undefined;
				draftPendingRef.current = null;
				draftWrittenRef.current = {
					text: "",
					attachments: [],
					updatedAt: sentAt,
				};
				setDraftStamp(undefined);
				if (mode === null) {
					setPendingMessages((previous) =>
						previous.map((item) =>
							item.id === pendingId && item.key === key
								? { ...item, queued: true }
								: item,
						),
					);
				}
				const runRecord: PendingRunRecord = {
					key,
					workspace: ws,
					conversation,
					baseline,
					state: { confirmed: false, falseCount: 0 },
				};
				pendingRunRef.current = runRecord;
				latestRunningRef.current.delete(key);
				setPendingRun(runRecord);
				void refreshWorkspaceState(ws, key);
				return true;
			} catch (caught) {
				if (
					token === sendTokenRef.current &&
					ws === workspaceNameRef.current &&
					keyRef.current === key
				) {
					if (mode !== null) {
						if (sentMarksRef.current.get(words) === mode) {
							sentMarksRef.current.delete(words);
						}
						setOptimisticQueued((previous) =>
							previous.filter((item) => item.id !== pendingId),
						);
					} else {
						setPendingMessages((previous) =>
							previous.filter((item) => item.id !== pendingId),
						);
					}
					setConversationError(errorSentence(caught));
					if (composerTextRef.current === "") {
						setComposerTextNow(originalText);
						if (attachmentsRef.current.length === 0) {
							setAttachmentsNow(previousAttachments);
						}
						draftEditRef.current = {
							text: originalText,
							attachments: readyAttachmentsOf(previousAttachments),
						};
						if (previousStamp !== undefined) setDraftStamp(previousStamp);
					}
				}
				return false;
			} finally {
				if (activeSendKeyRef.current === key) activeSendKeyRef.current = "";
				sendPendingRef.current = false;
			}
		},
		[refreshWorkspaceState, setAttachmentsNow, setComposerTextNow],
	);

	const abortConversation = useCallback(
		async (conversationId?: string): Promise<boolean> => {
			if (!enabledRef.current || abortPendingRef.current) return false;
			const ws = workspaceNameRef.current;
			const conversation = conversationId ?? selectedConversationIdRef.current;
			if (conversation === undefined) return false;
			const currentKey =
				selectedConversationIdRef.current === undefined
					? undefined
					: `${ws}\u0000${selectedConversationIdRef.current}`;
			const expectedKey =
				conversation === selectedConversationIdRef.current ? currentKey : undefined;
			const targetKey = `${ws}\u0000${conversation}`;
			abortPendingRef.current = true;
			setConversationError(null);
			try {
				await desktopBridge().abortConversation(ws, conversation);
				if (ws === workspaceNameRef.current) {
					if (activeSendKeyRef.current === targetKey) {
						sendTokenRef.current += 1;
						activeSendKeyRef.current = "";
					}
					setPendingMessages((previous) =>
						previous.filter((item) => item.key !== targetKey),
					);
					setOptimisticQueued((previous) =>
						previous.filter((item) => item.key !== targetKey),
					);
					if (pendingRunRef.current?.key === targetKey) {
						pendingRunRef.current = null;
						setPendingRun(null);
					}
					await refreshWorkspaceState(ws, expectedKey ?? undefined);
				}
				return true;
			} catch (caught) {
				if (ws === workspaceNameRef.current) {
					setConversationError(errorSentence(caught));
				}
				return false;
			} finally {
				abortPendingRef.current = false;
			}
		},
		[refreshWorkspaceState],
	);

	const retryWorkspace = useCallback(() => {
		setWorkspaceReload((value) => value + 1);
	}, []);

	const reconnectStream = useCallback(() => {
		manualReconnectRef.current?.();
	}, []);

	const clearConversationError = useCallback(() => {
		setConversationError(null);
	}, []);

	const secretTarget = useCallback((requestId: string): string => {
		const request = pendingSecretsRef.current.find((item) => item.requestId === requestId);
		const conversation = request?.conversationId ?? selectedConversationIdRef.current;
		if (conversation === undefined || conversation === "") {
			throw new Error("no conversation is open");
		}
		return conversation;
	}, []);

	const dropSecret = useCallback(
		(requestId: string, outcome: "saved" | "cancelled"): void => {
			secretTyped.delete(requestId);
			setSecretStore((current) => ({
				...current,
				items: current.items.filter((item) => item.requestId !== requestId),
				answered: mergeAnsweredSecrets(
					current.answered,
					answeredFrom(
						current.items.find((item) => item.requestId === requestId),
						outcome,
					),
				),
			}));
		},
		[secretTyped],
	);

	const answerSecret = useCallback(
		async (requestId: string, input: SecretAnswerInput | SecretRemoveInput): Promise<void> => {
			await desktopBridge().answerSecretRequest(
				workspaceNameRef.current,
				secretTarget(requestId),
				requestId,
				input,
			);
			dropSecret(requestId, "saved");
		},
		[secretTarget, dropSecret],
	);

	const cancelSecret = useCallback(
		async (requestId: string): Promise<void> => {
			await desktopBridge().cancelSecretRequest(
				workspaceNameRef.current,
				secretTarget(requestId),
				requestId,
			);
			dropSecret(requestId, "cancelled");
		},
		[secretTarget, dropSecret],
	);

	const secretRequests = useMemo(
		() => pendingSecrets.filter((item) => item.conversationId === selectedConversationId),
		[pendingSecrets, selectedConversationId],
	);
	const answeredSecrets = useMemo(
		() =>
			secretStore.workspace === workspaceName
				? secretStore.answered.filter(
						(item) => item.conversationId === selectedConversationId,
					)
				: [],
		[secretStore, workspaceName, selectedConversationId],
	);

	const workspaceTitle = workspace?.title ?? workspaceName;
	useEffect(() => {
		if (desktopBridge().kind !== "tauri") return;
		for (const item of pendingSecrets) {
			if (item.queued !== true || item.conversationId === undefined) continue;
			const key = `${gatewayId ?? ""}\u0000${workspaceName}\u0000${item.requestId}`;
			if (notifiedSecretsRef.current.has(key)) continue;
			notifiedSecretsRef.current.add(key);
			const title = conversations.find((entry) => entry.id === item.conversationId)?.title;
			void desktopBridge()
				.notifySecretNeeded({
					workspace: workspaceName,
					conversation: item.conversationId,
					sessionTitle: title === undefined || title === "" ? workspaceTitle : title,
				})
				.catch(() => undefined);
		}
	}, [pendingSecrets, conversations, gatewayId, workspaceName, workspaceTitle]);

	const effectiveLoading =
		loadingWorkspace || (enabled && workspace === undefined && workspaceError === null);
	const composerBlocked = composerBlockedFor(extras.providers);
	const composerChips = composerChipsFor(extras);
	const pins = useMemo<ComposerPins>(
		() => ({
			providers: extras.providers,
			agent: extras.agent,
			defaultModel: extras.defaultModel,
			defaultThinking: extras.defaultThinking,
			defaultAgent: extras.defaultAgent,
			inherited: extras.inherited,
			agents: extras.agents,
			subagent: extras.subagent,
			can: extras.can,
			resolvedAgentName: extras.resolvedAgentName,
			hasConversation: selectedConversationId !== undefined,
		}),
		[extras, selectedConversationId],
	);
	const effectiveProvider = extras.agent?.provider || extras.defaultModel?.provider || "";
	const effectiveModelId = extras.agent?.modelId || extras.defaultModel?.modelId || "";
	const contextWindow = extras.providers
		.find((provider) => provider.id === effectiveProvider)
		?.models.find((model) => model.id === effectiveModelId)?.contextWindow;
	const capabilities = extras.capabilities;
	const contextUsed = useMemo(() => contextUsedOf(rawEntries, docs), [rawEntries, docs]);
	const contextText =
		contextUsed === undefined ? undefined : formatContext(contextUsed, contextWindow);
	const engineName = extras.sandbox?.engine || workspace?.engine || "";
	const substitutes = extras.engines.some(
		(engine) => engine.name === engineName && engine.substitutes === true,
	);
	const harnessDown = extras.workerUp === false;
	const ambient = ambientState({
		ready: enabled && workspace !== undefined && !effectiveLoading,
		workerUp: extras.workerUp ?? true,
		connection: streamState === "reconnecting" ? "reconnecting" : "live",
	});
	const uploadingAttachments = attachments.filter((item) => item.status === "uploading").length;
	const inspector = deriveInspector({
		run: {
			running,
			runStartedAt: extras.runStartedAt ?? docs?.["pi.live"]?.run?.startedAt,
			runElapsedMs: extras.runElapsedMs ?? docs?.["pi.live"]?.run?.elapsedMs,
			model:
				composerChips.model !== "none" ? composerChips.model : selectedConversation?.model,
			thinking:
				composerChips.thinking !== "none"
					? composerChips.thinking
					: selectedConversation?.thinking,
			queued: inboxItems.length,
			sandbox: extras.sandbox,
			workspaceEngine: workspace?.engine,
			workerUp: extras.workerUp,
			workerError: extras.workerError,
			workerPid: extras.workerPid,
		},
		usage: {
			tokens: selectedConversation?.tokens,
			cost: selectedConversation?.cost,
			usageDoc: docs?.["pi.usage"],
			entries: rawEntries,
			liveUsage: docs?.["pi.live"]?.generation?.message?.usage,
			contextWindow,
		},
		session: {
			children: selectedConversation?.children,
			subagents: selectedConversation?.subagents,
			runsOk: selectedConversation?.runsOk,
			runsFailed: selectedConversation?.runsFailed,
			filesTouched: selectedConversation?.filesTouched,
			queued: inboxItems.length,
		},
	});

	return {
		workspaceName,
		workspace,
		workspaces,
		conversations: displayConversations,
		selectedConversationId,
		entries,
		hasEarlier,
		loadingEarlier,
		loadingWorkspace: effectiveLoading,
		workspaceError,
		transcriptError,
		conversationError,
		streamState,
		composerBlocked,
		composerChips,
		pins,
		commands: slashCommands,
		secretRequests,
		answeredSecrets,
		secretJump,
		jumpToSecret: setSecretJump,
		clearSecretJump,
		secretTyped,
		pendingSecrets,
		secretAdmin,
		substitutes,
		contextUsed,
		contextWindow,
		contextText,
		ambient,
		workerError: extras.workerError,
		harnessDown,
		composerText,
		draftStamp,
		attachments,
		uploadingAttachments,
		capabilities,
		steerable: capabilities.steer,
		queuedRows,
		inspector,
		running,
		working,
		updateSummary: extras.updateSummary,
		attachFiles,
		removeAttachment,
		answerSecret,
		cancelSecret,
		cancelQueued,
		selectWorkspace,
		selectConversation,
		loadEarlier,
		retryWorkspace,
		reconnectStream,
		newConversation,
		sendMessage,
		abortConversation,
		renameConversation,
		hideConversation,
		forkConversation,
		compactPreview,
		compactConversation,
		setConversationAgent,
		setComposerText,
		clearConversationError,
	};
}
