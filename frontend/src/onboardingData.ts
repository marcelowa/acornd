import type {
	AccountPasskey,
	AccountPasskeysAnswer,
	DesktopHandoffDecision,
	DesktopHandoffInfo,
	DesktopHandoffStart,
	DesktopHandoffStatus,
	DoorReport,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RemoteStep,
	RemoteZone,
	SessionDevice,
	SessionDevicesAnswer,
	SessionInfo,
} from "./bridge";

/** The token a gate page reads from its fragment, falling back to the old ?code= query. */
export function linkTokenFromLocation(search: string, hash: string): string {
	const rawHash = hash.replace(/^#/, "");
	let token = "";
	if (rawHash.trim() !== "") {
		try {
			token = decodeURIComponent(rawHash);
		} catch {
			token = rawHash;
		}
	}
	if (token.trim() === "") {
		token = new URLSearchParams(search).get("code") ?? "";
	}
	return token.trim();
}

/** The desktop handoff request id from /desktop/connect#<id> (or #request=<id>). */
export function desktopHandoffRequestFromFragment(hash: string): string | null {
	const raw = hash.replace(/^#/, "").trim();
	if (raw === "") return null;
	let decoded = raw;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		decoded = raw;
	}
	const value = decoded.startsWith("request=") ? decoded.slice("request=".length) : decoded;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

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

export function parseSessionInfo(raw: unknown): SessionInfo {
	const record = isRecord(raw) ? raw : {};
	return {
		setup: booleanOf(record.setup) ?? false,
		email: textOf(record.email) ?? "",
		signedIn: booleanOf(record.signedIn) ?? false,
		verified: booleanOf(record.verified) ?? false,
	};
}

function desktopHandoffStatusOf(value: unknown): DesktopHandoffStatus | undefined {
	return value === "pending" || value === "approved" || value === "cancelled" ? value : undefined;
}

export function parseDesktopHandoffStart(raw: unknown): DesktopHandoffStart {
	if (!isRecord(raw)) throw new Error("gateway: invalid desktop sign-in response");
	const id = textOf(raw.id)?.trim() ?? "";
	const url = textOf(raw.url)?.trim() ?? "";
	const expiresAt = (textOf(raw.expiresAt) ?? textOf(raw.expires_at))?.trim() ?? "";
	if (
		id === "" ||
		expiresAt === "" ||
		!(url.startsWith("https://") || url.startsWith("http://")) ||
		!url.includes("/desktop/connect#")
	) {
		throw new Error("gateway: invalid desktop sign-in response");
	}
	return { id, url, expiresAt };
}

export function parseDesktopHandoffInfo(raw: unknown): DesktopHandoffInfo {
	if (!isRecord(raw)) throw new Error("gateway: invalid desktop sign-in response");
	const label = textOf(raw.label)?.trim() ?? "";
	const status = desktopHandoffStatusOf(raw.status);
	const expiresAt = (textOf(raw.expiresAt) ?? textOf(raw.expires_at))?.trim() ?? "";
	if (label === "" || status === undefined || expiresAt === "") {
		throw new Error("gateway: invalid desktop sign-in response");
	}
	return { label, status, expiresAt };
}

export function parseDesktopHandoffDecision(raw: unknown): DesktopHandoffDecision {
	if (!isRecord(raw)) throw new Error("gateway: invalid desktop sign-in response");
	const status = desktopHandoffStatusOf(raw.status);
	if (status !== "approved" && status !== "cancelled") {
		throw new Error("gateway: invalid desktop sign-in response");
	}
	return { status };
}

function parseSessionDevice(raw: unknown): SessionDevice | undefined {
	if (!isRecord(raw)) return undefined;
	const id = textOf(raw.id)?.trim();
	if (id === undefined || id === "") return undefined;
	return {
		id,
		client: textOf(raw.client) ?? "",
		label: textOf(raw.label) ?? "",
		created: textOf(raw.created) ?? "",
		last_seen: textOf(raw.last_seen) ?? "",
		expires_at: textOf(raw.expires_at) ?? "",
		current: booleanOf(raw.current) ?? false,
	};
}

/** The canonical {"devices":[...]} answer; old duplicate keys are never read. */
export function parseSessionDevicesAnswer(raw: unknown): SessionDevicesAnswer {
	const record = isRecord(raw) ? raw : {};
	const devices: SessionDevice[] = [];
	if (Array.isArray(record.devices)) {
		for (const item of record.devices) {
			const parsed = parseSessionDevice(item);
			if (parsed !== undefined) devices.push(parsed);
		}
	}
	return { devices };
}

function parseAccountPasskey(raw: unknown): AccountPasskey | undefined {
	if (!isRecord(raw)) return undefined;
	const id = textOf(raw.id)?.trim();
	if (id === undefined || id === "") return undefined;
	const name = textOf(raw.name)?.trim();
	return {
		id,
		...(name === undefined || name === "" ? {} : { name }),
		created: textOf(raw.created) ?? "",
		rp_id: textOf(raw.rp_id) ?? "",
	};
}

/** The canonical {"passkeys":[...]} answer; key material is never read. */
export function parseAccountPasskeysAnswer(raw: unknown): AccountPasskeysAnswer {
	const record = isRecord(raw) ? raw : {};
	const passkeys: AccountPasskey[] = [];
	if (Array.isArray(record.passkeys)) {
		for (const item of record.passkeys) {
			const parsed = parseAccountPasskey(item);
			if (parsed !== undefined) passkeys.push(parsed);
		}
	}
	return { passkeys };
}

function parseRemoteStep(raw: unknown): RemoteStep | undefined {
	if (!isRecord(raw)) return undefined;
	const name = textOf(raw.name);
	if (name === undefined || name === "") return undefined;
	return {
		name,
		created: booleanOf(raw.created) ?? false,
		moved: booleanOf(raw.moved),
		detail: textOf(raw.detail),
	};
}

export function parseRemoteStatus(raw: unknown): RemoteStatus {
	const record = isRecord(raw) ? raw : {};
	const steps = Array.isArray(record.steps)
		? record.steps
				.map((item) => parseRemoteStep(item))
				.filter((item): item is RemoteStep => item !== undefined)
		: undefined;
	return {
		configured: booleanOf(record.configured) ?? false,
		hostname: textOf(record.hostname),
		zoneId: textOf(record.zoneId),
		accountId: textOf(record.accountId),
		updated: textOf(record.updated),
		tunnelId: textOf(record.tunnelId),
		tunnel: textOf(record.tunnel),
		tunnelDetail: textOf(record.tunnelDetail),
		restartRequired: booleanOf(record.restartRequired),
		steps,
	};
}

export function parseRemotePreview(raw: unknown): RemotePreview {
	const record = isRecord(raw) ? raw : {};
	const zones: RemoteZone[] = [];
	if (Array.isArray(record.zones)) {
		for (const item of record.zones) {
			if (!isRecord(item)) continue;
			const name = textOf(item.name);
			const id = textOf(item.id);
			if (name === undefined || name === "" || id === undefined || id === "") continue;
			zones.push({ name, id, accountId: textOf(item.accountId) ?? "" });
		}
	}
	return { zones };
}

export function parseRemoteEnable(raw: unknown): RemoteEnableResult {
	const record = isRecord(raw) ? raw : {};
	return { restarting: booleanOf(record.restarting) ?? false };
}

export function parseDoorReport(raw: unknown): DoorReport {
	const record = isRecord(raw) ? raw : {};
	return {
		ok: booleanOf(record.ok) ?? false,
		status: numberOf(record.status) ?? 0,
		detail: textOf(record.detail) ?? "",
	};
}

export type OnboardingStep = "connect" | "claim" | "remote" | "provider" | "models";

export function completeHostname(input: string, zone: string): string {
	const name = input
		.trim()
		.toLowerCase()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
		.replace(/\/+$/, "");
	if (name === "") return "";
	const suffix = zone.trim().toLowerCase().replace(/\.$/, "");
	if (suffix === "") return name;
	if (!name.includes(".")) return `${name}.${suffix}`;
	return name;
}

export function skipStep(step: OnboardingStep): OnboardingStep | "finish" {
	switch (step) {
		case "remote":
			return "provider";
		case "provider":
			return "models";
		case "models":
			return "finish";
		case "connect":
			return "connect";
		case "claim":
			return "claim";
		default:
			return step;
	}
}

export function nextStep(step: OnboardingStep): OnboardingStep {
	switch (step) {
		case "remote":
			return "provider";
		case "provider":
			return "models";
		case "connect":
			return "connect";
		case "claim":
			return "claim";
		case "models":
			return "models";
	}
}

export interface AllowedModelChoice {
	provider: string;
	modelId: string;
	key: string;
}

export function allowedChoicesFromSelection(
	providers: { id: string; models: { id: string }[] }[],
	selected: Record<string, string[]>,
): AllowedModelChoice[] {
	const choices: AllowedModelChoice[] = [];
	for (const provider of providers) {
		const allowed = new Set(selected[provider.id] ?? []);
		if (allowed.size === 0) continue;
		for (const model of provider.models) {
			if (!allowed.has(model.id)) continue;
			choices.push({
				provider: provider.id,
				modelId: model.id,
				key: `${provider.id}/${model.id}`,
			});
		}
	}
	return choices;
}

export function defaultModelKey(choices: AllowedModelChoice[], preferred: string): string {
	if (choices.length === 0) return "";
	if (preferred !== "" && choices.some((choice) => choice.key === preferred)) return preferred;
	return choices[0]?.key ?? "";
}

export function preferredDefaultKey(input: {
	installDefaultsModel?: { provider: string; modelId: string } | undefined;
	defaultModel?: { provider: string; modelId: string } | undefined;
}): string {
	const binding = input.installDefaultsModel ?? input.defaultModel;
	return binding === undefined ? "" : `${binding.provider}/${binding.modelId}`;
}

export function allowlistUpdates(
	providers: { id: string; models: { id: string }[] }[],
	initial: Record<string, string[]>,
	selected: Record<string, string[]>,
): { provider: string; models: string[] }[] {
	const updates: { provider: string; models: string[] }[] = [];
	for (const provider of providers) {
		const order = provider.models.map((model) => model.id);
		const initialSet = new Set(initial[provider.id] ?? []);
		const selectedSet = new Set(selected[provider.id] ?? []);
		const before = order.filter((id) => initialSet.has(id));
		const after = order.filter((id) => selectedSet.has(id));
		if (before.length === after.length && before.every((id, index) => id === after[index])) {
			continue;
		}
		updates.push({ provider: provider.id, models: after });
	}
	return updates;
}

export function tunnelLine(tunnel: string | undefined, detail: string | undefined): string {
	switch (tunnel) {
		case undefined:
			return "";
		case "connected":
			return "the tunnel is connected";
		case "connecting":
		case "starting":
			return "the tunnel is connecting…";
		case "restarting":
			return "the tunnel is restarting";
		case "stopped":
			return "the tunnel is stopped";
		case "not started":
			return detail === undefined || detail === ""
				? "the tunnel is not running"
				: `the tunnel is not running: ${detail}`;
		default:
			return "";
	}
}
