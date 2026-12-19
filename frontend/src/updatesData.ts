import type { UpdateRelease } from "./bridge";

export const BETWEEN_LIMIT = 20;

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

function relationOf(value: unknown): UpdateRelease["relation"] {
	return value === "running" || value === "newer" || value === "older" || value === "unknown"
		? value
		: "unknown";
}

export function parseUpdateRelease(raw: unknown): UpdateRelease | undefined {
	if (!isRecord(raw)) return undefined;
	const tag = textOf(raw.tag)?.trim();
	if (tag === undefined || tag === "") return undefined;
	return {
		tag,
		name: textOf(raw.name) ?? tag,
		notes: textOf(raw.notes) ?? "",
		publishedAt: textOf(raw.publishedAt) ?? "",
		prerelease: booleanOf(raw.prerelease) ?? false,
		downloadSize: Math.max(0, numberOf(raw.downloadSize) ?? 0),
		workerSize: Math.max(0, numberOf(raw.workerSize) ?? 0),
		relation: relationOf(raw.relation),
	};
}

export function parseUpdateReleases(raw: unknown): UpdateRelease[] {
	const record = isRecord(raw) ? raw : Array.isArray(raw) ? { releases: raw } : {};
	const list = Array.isArray(record.releases) ? record.releases : [];
	const releases: UpdateRelease[] = [];
	for (const item of list) {
		const parsed = parseUpdateRelease(item);
		if (parsed !== undefined) releases.push(parsed);
	}
	return releases;
}

export function parseUpdateNotes(raw: unknown): Record<string, string> {
	const record = isRecord(raw) ? raw : {};
	const notes = isRecord(record.notes) ? record.notes : record;
	const parsed: Record<string, string> = {};
	for (const [tag, value] of Object.entries(notes)) {
		if (typeof value === "string") parsed[tag] = value;
	}
	return parsed;
}

export function betweenReleases(
	releases: UpdateRelease[] | undefined,
	targetTag: string,
	targetIsNewer: boolean,
): UpdateRelease[] {
	if (releases === undefined || !targetIsNewer) return [];
	return releases
		.filter((release) => release.relation === "newer" && release.tag !== targetTag)
		.slice(0, BETWEEN_LIMIT);
}

export function notesTags(between: UpdateRelease[]): string[] {
	return between.map((release) => release.tag).filter((tag) => tag !== "");
}

export interface BuildTrack {
	seen: string | undefined;
	reload: boolean;
}

export function trackBuild(seen: string | undefined, current: string | undefined): BuildTrack {
	if (current === undefined || current === "") return { seen, reload: false };
	if (seen === undefined || seen === "") return { seen: current, reload: false };
	return { seen, reload: seen !== current };
}

export function releaseRunsLine(runs: { workspace: string; runs: number }[]): string {
	const total = runs.reduce((sum, item) => sum + item.runs, 0);
	const where = runs.map((item) => `${item.workspace} (${item.runs})`).join(", ");
	return `${total === 1 ? "1 run is" : `${total} runs are`} live across ${where} · installing asks first`;
}

export interface UpdateSummaryView {
	current: string;
	latest: string;
	available: boolean;
	failed: string;
	restartRequired: boolean;
}

export function parseUpdateSummary(raw: unknown): UpdateSummaryView | undefined {
	if (!isRecord(raw)) return undefined;
	const current = textOf(raw.current) ?? "";
	if (
		current === "" &&
		raw.latest === undefined &&
		raw.available === undefined &&
		raw.failed === undefined &&
		raw.restartRequired === undefined
	) {
		return undefined;
	}
	return {
		current,
		latest: textOf(raw.latest) ?? "",
		available: booleanOf(raw.available) ?? false,
		failed: textOf(raw.failed) ?? "",
		restartRequired: booleanOf(raw.restartRequired) ?? false,
	};
}
