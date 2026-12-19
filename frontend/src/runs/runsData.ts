import type { RunRow } from "../bridge";

export interface WorkspaceCount {
	workspace: string;
	count: number;
}

export interface RunsSummary {
	total: number;
	workspaces: WorkspaceCount[];
	totalCost: number;
	maxUpdatedAt: number;
}

export function matchesRunQuery(run: RunRow, query: string): boolean {
	const needle = query.trim().toLowerCase();
	if (needle === "") return true;
	const haystack = [
		run.title,
		run.workspace,
		run.model ?? "",
		run.thinking ?? "",
		run.conversationId,
	]
		.join(" ")
		.toLowerCase();
	return haystack.includes(needle);
}

export function filterRuns(runs: RunRow[], workspace: string | null, query: string): RunRow[] {
	return runs.filter(
		(run) => (workspace === null || run.workspace === workspace) && matchesRunQuery(run, query),
	);
}

export function workspaceCounts(runs: RunRow[], query = ""): WorkspaceCount[] {
	const counts = new Map<string, number>();
	for (const run of runs) {
		if (!counts.has(run.workspace)) counts.set(run.workspace, 0);
	}
	for (const run of runs) {
		if (matchesRunQuery(run, query)) {
			counts.set(run.workspace, (counts.get(run.workspace) ?? 0) + 1);
		}
	}
	return [...counts.entries()]
		.map(([workspace, count]) => ({ workspace, count }))
		.sort((left, right) => left.workspace.localeCompare(right.workspace));
}

export function resolveWorkspace(workspace: string | null, runs: RunRow[]): string | null {
	if (workspace === null) return null;
	return runs.some((run) => run.workspace === workspace) ? workspace : null;
}

export function summarizeRuns(runs: RunRow[]): RunsSummary {
	let totalCost = 0;
	let maxUpdatedAt = 0;
	for (const run of runs) {
		if (Number.isFinite(run.cost)) totalCost += run.cost;
		if (Number.isFinite(run.updatedAt) && run.updatedAt > maxUpdatedAt) {
			maxUpdatedAt = run.updatedAt;
		}
	}
	return {
		total: runs.length,
		workspaces: workspaceCounts(runs),
		totalCost,
		maxUpdatedAt,
	};
}
