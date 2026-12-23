import type {
	DoorReport,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RemoteStep,
	RemoteZone,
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
		tokenStored: booleanOf(record.tokenStored),
		hostname: textOf(record.hostname),
		zoneId: textOf(record.zoneId),
		accountId: textOf(record.accountId),
		teamDomain: textOf(record.teamDomain),
		audience: textOf(record.audience),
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
	return { zones, teamDomain: textOf(record.teamDomain) };
}

export function parseRemoteEnable(raw: unknown): RemoteEnableResult {
	const record = isRecord(raw) ? raw : {};
	return { restarting: booleanOf(record.restarting) ?? false };
}

export function parseDoorReport(raw: unknown): DoorReport {
	const record = isRecord(raw) ? raw : {};
	return {
		guarded: booleanOf(record.guarded) ?? false,
		status: numberOf(record.status) ?? 0,
		login: textOf(record.login),
		keys: booleanOf(record.keys) ?? false,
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

export function doorReportState(report: DoorReport): string {
	const guarded = report.guarded ? "guarded" : "not guarded";
	return `${guarded} · ${report.status}`;
}

export function doorReportKeys(report: DoorReport): string {
	return report.keys ? "keys reachable" : "keys unreachable";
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

export function doorPublished(login: string | undefined, audience: string | undefined): boolean {
	if (login === undefined || audience === undefined || audience === "") return false;
	const query = login.indexOf("?");
	if (query < 0) return false;
	const kid = new URLSearchParams(login.slice(query + 1)).get("kid");
	return kid === audience;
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
