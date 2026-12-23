import type {
	AgentGuard,
	AgentLayerTrace,
	AgentSummaryView,
	AgentsData,
	DefaultsAgentOption,
	DefaultsOrigins,
	DefaultsScope,
	DefaultsState,
	DefaultModelBinding,
	Person,
	PeopleAnswer,
	PersonLinkAnswer,
	PersonPasskey,
	PersonLink,
	ResolvedAgentView,
	RunRow,
	RunsAnswer,
	SecretMeta,
	SecretsAnswer,
	UpdateRunning,
	UpdateStatus,
	WorkspaceEngineInfo,
	WorkspaceEntry,
	WorkspaceMember,
	WorkspacesListing,
	WorkspaceSupportFile,
	WorkspaceSupportPreview,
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

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const strings: string[] = [];
	for (const item of value) {
		if (typeof item === "string") strings.push(item);
	}
	return strings;
}

function parseEngine(raw: unknown): WorkspaceEngineInfo | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	return {
		name,
		default: booleanOf(raw.default) ?? false,
		isolated: booleanOf(raw.isolated) ?? false,
		installed: booleanOf(raw.installed) ?? false,
		version: textOf(raw.version) ?? "",
		substitutes: booleanOf(raw.substitutes) ?? false,
		problem: textOf(raw.problem) ?? "",
	};
}

function parseMember(raw: unknown): WorkspaceMember | undefined {
	if (typeof raw === "string") {
		const email = raw.trim();
		if (email === "") return undefined;
		return { email, role: "guest" };
	}
	if (!isRecord(raw)) return undefined;
	const email = (textOf(raw.email) ?? "").trim();
	if (email === "") return undefined;
	return { email, role: textOf(raw.role) ?? "guest" };
}

function parseMembers(value: unknown): WorkspaceMember[] {
	if (!Array.isArray(value)) return [];
	const members: WorkspaceMember[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		const member = parseMember(item);
		if (member === undefined || seen.has(member.email)) continue;
		seen.add(member.email);
		members.push(member);
	}
	return members;
}

function parseWorkspace(raw: unknown): WorkspaceEntry | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	const kindField = textOf(raw.kind);
	const personal = booleanOf(raw.personal) ?? (kindField === "personal" || name === "personal");
	const kind = kindField ?? (personal ? "personal" : "room");
	const running = booleanOf(raw.running) ?? false;
	return {
		name,
		path: textOf(raw.path) ?? "",
		title: textOf(raw.title) ?? name,
		personal,
		kind,
		members: parseMembers(raw.members),
		image: textOf(raw.image) ?? "",
		network: textOf(raw.network) ?? "",
		private: booleanOf(raw.private) ?? false,
		keep_alive: booleanOf(raw.keep_alive) ?? false,
		engine: textOf(raw.engine) ?? "",
		disable_vm_nesting: booleanOf(raw.disable_vm_nesting) ?? false,
		disable_devices: booleanOf(raw.disable_devices) ?? false,
		running,
		can_administer: booleanOf(raw.can_administer) ?? false,
		status: textOf(raw.status) ?? (running ? "ready" : "stopped"),
		stage: textOf(raw.stage) ?? "",
		error: textOf(raw.error) ?? "",
	};
}

export function parseWorkspacesListing(raw: unknown): WorkspacesListing {
	const record = isRecord(raw) ? raw : {};
	const workspaces: WorkspaceEntry[] = [];
	if (Array.isArray(record.workspaces)) {
		for (const item of record.workspaces) {
			const parsed = parseWorkspace(item);
			if (parsed !== undefined) workspaces.push(parsed);
		}
	}
	const engines: WorkspaceEngineInfo[] = [];
	if (Array.isArray(record.engines)) {
		for (const item of record.engines) {
			const parsed = parseEngine(item);
			if (parsed !== undefined) engines.push(parsed);
		}
	}
	return {
		workspacesDir: textOf(record.workspacesDir) ?? "",
		workspaces,
		engines,
	};
}

function parseSupportFile(raw: unknown): WorkspaceSupportFile | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	return {
		name,
		size: Math.max(0, numberOf(raw.size) ?? 0),
	};
}

export function parseWorkspaceSupportPreview(raw: unknown): WorkspaceSupportPreview {
	const record = isRecord(raw) ? raw : {};
	const createdValue = record.created;
	let created = "";
	if (typeof createdValue === "string") {
		created = createdValue;
	} else if (numberOf(createdValue) !== undefined) {
		const date = new Date(numberOf(createdValue) ?? 0);
		if (Number.isFinite(date.getTime())) created = date.toISOString();
	}
	const files: WorkspaceSupportFile[] = [];
	if (Array.isArray(record.files)) {
		for (const item of record.files) {
			const parsed = parseSupportFile(item);
			if (parsed !== undefined) files.push(parsed);
		}
	}
	return {
		workspace: textOf(record.workspace) ?? "",
		created,
		files,
		redactions: stringList(record.redactions),
		warnings: stringList(record.warnings),
	};
}

function parseRunRow(raw: unknown): RunRow | undefined {
	if (!isRecord(raw)) return undefined;
	const conversationId = textOf(raw.conversationId) ?? "";
	if (conversationId === "") return undefined;
	const rawTitle = (textOf(raw.title) ?? "").trim();
	return {
		workspace: textOf(raw.workspace) ?? "",
		conversationId,
		title: rawTitle === "" ? "Untitled" : rawTitle,
		running: booleanOf(raw.running) ?? false,
		updatedAt: numberOf(raw.updatedAt) ?? 0,
		tokens: numberOf(raw.tokens) ?? 0,
		cost: numberOf(raw.cost) ?? 0,
		model: textOf(raw.model),
		thinking: textOf(raw.thinking),
		parent: textOf(raw.parent),
	};
}

export function parseRunsAnswer(raw: unknown): RunsAnswer {
	const record = isRecord(raw) ? raw : {};
	const runs: RunRow[] = [];
	if (Array.isArray(record.runs)) {
		for (const item of record.runs) {
			const parsed = parseRunRow(item);
			if (parsed !== undefined) runs.push(parsed);
		}
	}
	return { runs };
}

function parseLayerTrace(raw: unknown): AgentLayerTrace | undefined {
	if (!isRecord(raw)) return undefined;
	const layer = textOf(raw.layer) ?? "";
	const path = textOf(raw.path) ?? "";
	if (layer === "" && path === "") return undefined;
	return {
		layer,
		path,
		contributes: raw.contributes,
	};
}

function parseLayerTraces(value: unknown): AgentLayerTrace[] {
	if (!Array.isArray(value)) return [];
	const traces: AgentLayerTrace[] = [];
	for (const item of value) {
		const parsed = parseLayerTrace(item);
		if (parsed !== undefined) traces.push(parsed);
	}
	return traces;
}

function parseGuard(raw: unknown): AgentGuard | undefined {
	if (!isRecord(raw)) return undefined;
	const tool = textOf(raw.tool) ?? "";
	const reason = textOf(raw.reason) ?? "";
	if (tool === "" && reason === "") return undefined;
	return {
		tool,
		arg: textOf(raw.arg) ?? "",
		pattern: textOf(raw.pattern),
		outside: booleanOf(raw.outside) ?? false,
		reason,
	};
}

function parseGuards(value: unknown): AgentGuard[] {
	if (!Array.isArray(value)) return [];
	const guards: AgentGuard[] = [];
	for (const item of value) {
		const parsed = parseGuard(item);
		if (parsed !== undefined) guards.push(parsed);
	}
	return guards;
}

function parseResolvedAgent(raw: unknown, fallbackName: string): ResolvedAgentView {
	const record = isRecord(raw) ? raw : {};
	return {
		name: textOf(record.name) ?? fallbackName,
		description: textOf(record.description),
		source: textOf(record.source),
		model: textOf(record.model),
		thinking: textOf(record.thinking),
		instructions: textOf(record.instructions),
		skills: stringList(record.skills),
		allowTools: stringList(record.allowTools),
		denyTools: stringList(record.denyTools),
		guards: parseGuards(record.guards),
		layers: parseLayerTraces(record.layers),
	};
}

function parseAgentSummary(raw: unknown): AgentSummaryView | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	return {
		name,
		description: textOf(raw.description),
		source: textOf(raw.source) ?? "",
		layer: textOf(raw.layer) ?? "",
		resolved: parseResolvedAgent(raw.resolved, name),
	};
}

function parseSkill(raw: unknown): { name: string; description: string } | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	return { name, description: textOf(raw.description) ?? "" };
}

export function parseAgentsData(raw: unknown): AgentsData {
	const record = isRecord(raw) ? raw : {};
	const agents: AgentSummaryView[] = [];
	if (Array.isArray(record.agents)) {
		for (const item of record.agents) {
			const parsed = parseAgentSummary(item);
			if (parsed !== undefined) agents.push(parsed);
		}
	}
	const skills: { name: string; description: string }[] = [];
	if (Array.isArray(record.skills)) {
		for (const item of record.skills) {
			const parsed = parseSkill(item);
			if (parsed !== undefined) skills.push(parsed);
		}
	}
	return {
		defaults: parseLayerTraces(record.defaults),
		skills,
		agents,
	};
}

function parseBinding(raw: unknown): DefaultModelBinding | undefined {
	if (!isRecord(raw)) return undefined;
	const provider = textOf(raw.provider) ?? "";
	const modelId = textOf(raw.modelId) ?? "";
	if (provider === "" || modelId === "") return undefined;
	return {
		provider,
		modelId,
		thinkingLevel: textOf(raw.thinkingLevel),
	};
}

function parseScopeDefaults(raw: unknown): DefaultsScope {
	const record = isRecord(raw) ? raw : {};
	return {
		model: parseBinding(record.model),
		thinking: textOf(record.thinking),
		agent: textOf(record.agent),
	};
}

function parseOrigins(raw: unknown, fallback: unknown): DefaultsOrigins {
	const primary = isRecord(raw) ? raw : {};
	const secondary = isRecord(fallback) ? fallback : {};
	return {
		model: textOf(primary.model) ?? textOf(secondary.model),
		thinking: textOf(primary.thinking) ?? textOf(secondary.thinking),
		agent: textOf(primary.agent) ?? textOf(secondary.agent),
	};
}

function parseDefaultsAgent(raw: unknown): DefaultsAgentOption | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	return {
		name,
		description: textOf(raw.description),
		source: textOf(raw.source),
		layer: textOf(raw.layer),
	};
}

export function parseDefaultsState(raw: unknown): DefaultsState {
	const record = isRecord(raw) ? raw : {};
	const agents: DefaultsAgentOption[] = [];
	if (Array.isArray(record.agents)) {
		for (const item of record.agents) {
			const parsed = parseDefaultsAgent(item);
			if (parsed !== undefined) agents.push(parsed);
		}
	}
	const skills: { name: string; description: string }[] = [];
	if (Array.isArray(record.skills)) {
		for (const item of record.skills) {
			const parsed = parseSkill(item);
			if (parsed !== undefined) skills.push(parsed);
		}
	}
	const can = isRecord(record.can) ? record.can : undefined;
	const canMakeRoom =
		can !== undefined
			? (booleanOf(can.makeRoom) ?? false)
			: (booleanOf(record.canMakeRoom) ?? false);
	return {
		workspaceDefaults: parseScopeDefaults(record.workspaceDefaults),
		installDefaults: parseScopeDefaults(record.installDefaults),
		defaultModel: parseBinding(record.defaultModel),
		defaultThinking: textOf(record.defaultThinking) ?? "",
		defaultAgent: textOf(record.defaultAgent) ?? "",
		origins: parseOrigins(record.defaultsOrigin, record.origins),
		defaults: parseLayerTraces(record.defaults),
		agents,
		skills,
		admin: booleanOf(record.admin) ?? false,
		role: textOf(record.role),
		canMakeRoom,
	};
}

function parseSecret(raw: unknown): SecretMeta | undefined {
	if (!isRecord(raw)) return undefined;
	const name = (textOf(raw.name) ?? "").trim();
	if (name === "") return undefined;
	const substitutionRecord = isRecord(raw.substitution) ? raw.substitution : undefined;
	const substitution =
		substitutionRecord === undefined
			? undefined
			: {
					headers: booleanOf(substitutionRecord.headers) ?? false,
					query: booleanOf(substitutionRecord.query) ?? false,
					body: booleanOf(substitutionRecord.body) ?? false,
				};
	return {
		name,
		description: textOf(raw.description) ?? "",
		scope: textOf(raw.scope) ?? "",
		workspace: textOf(raw.workspace),
		hosts: stringList(raw.hosts),
		substitution,
		allowEnv: booleanOf(raw.allowEnv) ?? false,
		rotatedAt: textOf(raw.rotatedAt) ?? "",
		overrides: booleanOf(raw.overrides) ?? false,
		overridden: booleanOf(raw.overridden) ?? false,
		source: textOf(raw.source),
	};
}

function parseSecretsList(value: unknown): SecretMeta[] {
	if (!Array.isArray(value)) return [];
	const secrets: SecretMeta[] = [];
	for (const item of value) {
		const parsed = parseSecret(item);
		if (parsed !== undefined) secrets.push(parsed);
	}
	return secrets;
}

export function parseSecretsAnswer(raw: unknown): SecretsAnswer {
	const record = isRecord(raw) ? raw : {};
	const workspaceRecord = isRecord(record.workspace) ? record.workspace : undefined;
	const workspace =
		workspaceRecord === undefined
			? undefined
			: {
					name: textOf(workspaceRecord.name) ?? "",
					path: textOf(workspaceRecord.path) ?? "",
				};
	return {
		workspace,
		global: parseSecretsList(record.global),
		own: parseSecretsList(record.own),
		effective: parseSecretsList(record.effective),
	};
}

function parsePasskey(raw: unknown): PersonPasskey | undefined {
	if (!isRecord(raw)) return undefined;
	const name = textOf(raw.name);
	const created = textOf(raw.created);
	if ((name === undefined || name === "") && (created === undefined || created === "")) {
		return undefined;
	}
	return {
		...(name === undefined || name === "" ? {} : { name }),
		...(created === undefined || created === "" ? {} : { created }),
	};
}

function parsePersonLink(raw: unknown): PersonLink | undefined {
	if (!isRecord(raw)) return undefined;
	const kind = textOf(raw.kind);
	const expires = textOf(raw.expires);
	if (kind === undefined || kind === "" || expires === undefined) return undefined;
	return { kind, expires };
}

function parsePerson(raw: unknown): Person | undefined {
	if (!isRecord(raw)) return undefined;
	const email = (textOf(raw.email) ?? "").trim();
	if (email === "") return undefined;
	const passkeys: PersonPasskey[] = [];
	if (Array.isArray(raw.passkeys)) {
		for (const item of raw.passkeys) {
			const parsed = parsePasskey(item);
			if (parsed !== undefined) passkeys.push(parsed);
		}
	}
	const link = parsePersonLink(raw.link);
	return {
		email,
		name: textOf(raw.name),
		role: textOf(raw.role) ?? "member",
		state: textOf(raw.state) ?? "invited",
		models: stringList(raw.models),
		can_create: booleanOf(raw.can_create) ?? false,
		created: textOf(raw.created),
		last_seen: textOf(raw.last_seen),
		has_password: booleanOf(raw.has_password) ?? false,
		...(passkeys.length === 0 ? {} : { passkeys }),
		...(link === undefined ? {} : { link }),
	};
}

export function parsePeopleAnswer(raw: unknown): PeopleAnswer {
	const record = isRecord(raw) ? raw : {};
	const people: Person[] = [];
	if (Array.isArray(record.people)) {
		for (const item of record.people) {
			const parsed = parsePerson(item);
			if (parsed !== undefined) people.push(parsed);
		}
	}
	return { people };
}

export function parsePersonLinkAnswer(raw: unknown): PersonLinkAnswer {
	const record = isRecord(raw) ? raw : {};
	const people = parsePeopleAnswer(raw);
	return {
		...people,
		url: textOf(record.url) ?? "",
		code: textOf(record.code) ?? "",
		expires: textOf(record.expires) ?? "",
	};
}

function parseUpdateRunning(raw: unknown): UpdateRunning | undefined {
	if (!isRecord(raw)) return undefined;
	const workspace = (textOf(raw.workspace) ?? "").trim();
	if (workspace === "") return undefined;
	return {
		workspace,
		runs: Math.max(0, Math.trunc(numberOf(raw.runs) ?? 0)),
	};
}

export function parseUpdateStatus(raw: unknown): UpdateStatus {
	const record = isRecord(raw) ? raw : {};
	const runs: UpdateRunning[] = [];
	if (Array.isArray(record.runs)) {
		for (const item of record.runs) {
			const parsed = parseUpdateRunning(item);
			if (parsed !== undefined) runs.push(parsed);
		}
	}
	return {
		current: textOf(record.current) ?? "",
		latest: textOf(record.latest) ?? "",
		notes: textOf(record.notes) ?? "",
		channel: textOf(record.channel) ?? "",
		autoCheck: booleanOf(record.autoCheck) ?? false,
		checking: booleanOf(record.checking) ?? false,
		downloadSize: Math.max(0, numberOf(record.downloadSize) ?? 0),
		workerSize: Math.max(0, numberOf(record.workerSize) ?? 0),
		available: booleanOf(record.available) ?? false,
		failed: textOf(record.failed) ?? "",
		restartRequired: booleanOf(record.restartRequired) ?? false,
		backups: Array.isArray(record.backups) ? [...record.backups] : [],
		runsActive: booleanOf(record.runsActive) ?? false,
		runs,
	};
}

export function secretDelivery(secret: SecretMeta): "substitute" | "env" {
	const substitution = secret.substitution;
	if (
		substitution !== undefined &&
		(substitution.headers || substitution.query || substitution.body)
	) {
		return "substitute";
	}
	return "env";
}

export function formatBytes(size: number): string {
	const value = Number.isFinite(size) ? Math.max(0, size) : 0;
	if (value < 1000) return `${value} B`;
	if (value < 1_000_000) return `${Math.round(value / 1000)} KB`;
	return `${Math.round((value / 1_000_000) * 10) / 10} MB`;
}

export function formatCurrency(cost: number): string {
	const value = Number.isFinite(cost) ? cost : 0;
	return `$${value.toFixed(2)}`;
}

export function formatClock(unixMs: number): string {
	if (!Number.isFinite(unixMs)) return "";
	const date = new Date(unixMs);
	if (!Number.isFinite(date.getTime())) return "";
	const pad = (part: number) => String(part).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatRelativeTime(unixMs: number, now: number = Date.now()): string {
	if (!Number.isFinite(unixMs) || unixMs <= 0) return "";
	const diff = Math.max(0, now - unixMs);
	if (diff < 60_000) return "now";
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
	if (diff < 86_400_000) {
		const hours = Math.floor(diff / 3_600_000);
		const minutes = Math.floor((diff % 3_600_000) / 60_000);
		return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
	}
	const date = new Date(unixMs);
	return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

export function formatUpdatedTime(unixMs: number, now: number = Date.now()): string {
	return formatRelativeTime(unixMs, now);
}

export function workspaceSlug(title: string): string {
	const slug = title
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug === "" ? "workspace" : slug;
}
