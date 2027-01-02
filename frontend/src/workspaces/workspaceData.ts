import type { WorkspaceEngineInfo, WorkspaceEntry, WorkspaceMember } from "../bridge";
import { workspaceSlug } from "../slice8Data";

export type WorkspaceTone = "ok" | "run" | "warn" | "err" | "idle";
export type WorkspaceTagTone = "ok" | "warn" | "mute";

export function workspaceTone(status: string | undefined, running = false): WorkspaceTone {
	const value = (status ?? "").trim();
	if (value === "failed") return "err";
	if (value === "opening") return "run";
	if (value === "ready") return "ok";
	if (value === "stopped") return "idle";
	return running ? "ok" : "idle";
}

/** The words behind a workspace icon's colour, for its tooltip and for screen readers. */
export function workspaceDetail(workspace: { kind: string; status: string } | undefined): string {
	return workspace === undefined ? "" : `${workspace.kind} · ${workspace.status}`;
}

export function workspaceStatus(entry: WorkspaceEntry): string {
	const status = (entry.status ?? "").trim();
	if (status !== "") return status;
	return entry.running ? "ready" : "stopped";
}

export function workspaceStatusTone(status: string): WorkspaceTagTone {
	if (status === "ready") return "ok";
	if (status === "opening" || status === "failed") return "warn";
	return "mute";
}

export function workspaceKind(entry: WorkspaceEntry): string {
	const kind = (entry.kind ?? "").trim();
	if (kind !== "") return kind;
	return entry.personal ? "personal" : "room";
}

export function isPersonalWorkspace(entry: WorkspaceEntry): boolean {
	return entry.personal || workspaceKind(entry) === "personal";
}

export function workspaceMembers(entry: WorkspaceEntry): WorkspaceMember[] {
	return entry.members ?? [];
}

export function memberCountLabel(count: number): string {
	return `${count} member${count === 1 ? "" : "s"}`;
}

export function workspaceRowSummary(entry: WorkspaceEntry): string {
	const kind = workspaceKind(entry);
	const status = workspaceStatus(entry);
	const members = memberCountLabel(workspaceMembers(entry).length);
	return `${kind} · ${status} · ${members}`;
}

export interface WorkspaceCreateBody {
	name: string;
	title: string;
	engine?: string | undefined;
}

export function workspaceCreateBody(title: string, engine?: string): WorkspaceCreateBody {
	const trimmed = title.trim();
	const value = (engine ?? "").trim();
	return {
		name: workspaceSlug(trimmed),
		title: trimmed,
		...(value === "" ? {} : { engine: value }),
	};
}

export function engineDisplayName(name: string): string {
	return name === "microsandbox" ? "microVM" : name;
}

export function engineAvailable(engine: WorkspaceEngineInfo): boolean {
	return (engine.problem ?? "").trim() === "";
}

export function engineDownloads(engine: WorkspaceEngineInfo): boolean {
	return !engine.installed;
}

export function engineProblem(engine: WorkspaceEngineInfo): string {
	return (engine.problem ?? "").trim().replace(/^sandbox unavailable:\s*/, "");
}

export function engineLabel(engine: WorkspaceEngineInfo): string {
	const version = (engine.version ?? "").trim();
	let label =
		version === ""
			? engineDisplayName(engine.name)
			: `${engineDisplayName(engine.name)} ${version}`;
	const problem = engineProblem(engine);
	if (problem !== "") label += ` — ${problem}`;
	else if (!engineAvailable(engine)) label += " — not available on this machine";
	return label;
}

export function engineNote(engine: WorkspaceEngineInfo): string {
	const problem = engineProblem(engine);
	if (problem !== "") return problem;
	if (!engineAvailable(engine)) return "not available on this machine";
	if (!engine.installed) return "downloads on first start";
	return "";
}

export function parseCanMakeRoomState(raw: unknown): boolean | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const can =
		typeof record.can === "object" && record.can !== null
			? (record.can as Record<string, unknown>)
			: undefined;
	if (can !== undefined && typeof can.makeRoom === "boolean") return can.makeRoom;
	if (typeof record.canMakeRoom === "boolean") return record.canMakeRoom;
	const defaults = typeof record.can === "object" && record.can !== null ? record.can : undefined;
	void defaults;
	return undefined;
}

export function workspaceShareable(entry: WorkspaceEntry, activeWorkspace: string): boolean {
	return !isPersonalWorkspace(entry) && entry.name === activeWorkspace;
}

export interface EngineChoice {
	value: string;
	label: string;
	disabled: boolean;
}

export function engineChoices(
	engines: WorkspaceEngineInfo[],
	currentEngine: string | undefined,
): EngineChoice[] {
	const current = (currentEngine ?? "").trim();
	const choices = engines.map((engine) => ({
		value: engine.name,
		label: engineLabel(engine),
		disabled: !engineAvailable(engine),
	}));
	if (current === "") {
		if (!choices.some((choice) => choice.value === "")) {
			choices.unshift({ value: "", label: "default", disabled: true });
		}
	} else if (!choices.some((choice) => choice.value === current)) {
		choices.push({ value: current, label: current, disabled: true });
	}
	return choices;
}

export function defaultValueSelection(workspaces: WorkspaceEntry[]): string | null {
	const personal = workspaces.find(isPersonalWorkspace);
	if (personal !== undefined) return personal.name;
	return workspaces[0]?.name ?? null;
}

export function selectionAfterListing(
	workspaces: WorkspaceEntry[],
	previous: string | null,
	preferred?: string | null,
): string | null {
	if (
		preferred !== undefined &&
		preferred !== null &&
		workspaces.some((workspace) => workspace.name === preferred)
	) {
		return preferred;
	}
	if (previous !== null && workspaces.some((workspace) => workspace.name === previous)) {
		return previous;
	}
	return defaultValueSelection(workspaces);
}

export function selectionAfterRemove(
	workspaces: WorkspaceEntry[],
	removedName: string,
	previousIndex: number,
): string | null {
	if (workspaces.length === 0) return null;
	if (workspaces.some((workspace) => workspace.name === removedName)) {
		return selectionAfterListing(workspaces, removedName);
	}
	if (previousIndex >= 0 && previousIndex < workspaces.length) {
		return workspaces[previousIndex]?.name ?? null;
	}
	if (previousIndex >= workspaces.length) {
		return workspaces[workspaces.length - 1]?.name ?? null;
	}
	return defaultValueSelection(workspaces);
}
