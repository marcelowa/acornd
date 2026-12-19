import { describe, expect, it } from "vitest";
import type { RunRow } from "../bridge";
import { filterRuns, resolveWorkspace, summarizeRuns, workspaceCounts } from "../runs/runsData";

function run(overrides: Partial<RunRow> = {}): RunRow {
	return {
		workspace: "acornd",
		conversationId: "conv-1",
		title: "Refactor the SSE hub",
		running: true,
		updatedAt: 1_700_000_000_000,
		tokens: 100,
		cost: 0.25,
		model: "sonnet-4.5",
		thinking: "medium",
		...overrides,
	};
}

const runs: RunRow[] = [
	run(),
	run({
		workspace: "site",
		conversationId: "conv-2",
		title: "Budget page: images",
		updatedAt: 1_700_000_050_000,
		cost: 0.19,
		model: "haiku-4.5",
		thinking: "low",
	}),
	run({
		workspace: "site",
		conversationId: "conv-3",
		title: "Nightly docs build",
		updatedAt: 1_700_000_020_000,
		cost: 0.08,
		model: "haiku-4.5",
		thinking: undefined,
		parent: "conv-1",
	}),
];

describe("runs filtering and summary", () => {
	it("counts runs per workspace from the stored rows", () => {
		expect(workspaceCounts([])).toEqual([]);
		expect(workspaceCounts(runs)).toEqual([
			{ workspace: "acornd", count: 1 },
			{ workspace: "site", count: 2 },
		]);
		expect(workspaceCounts(runs, "nightly")).toEqual([
			{ workspace: "acornd", count: 0 },
			{ workspace: "site", count: 1 },
		]);
	});

	it("filters by workspace and searches title, workspace, model, thinking and id", () => {
		expect(filterRuns(runs, null, "").map((item) => item.conversationId)).toEqual([
			"conv-1",
			"conv-2",
			"conv-3",
		]);
		expect(filterRuns(runs, "site", "").map((item) => item.conversationId)).toEqual([
			"conv-2",
			"conv-3",
		]);
		expect(filterRuns(runs, null, "  BUDGET ").map((item) => item.conversationId)).toEqual([
			"conv-2",
		]);
		expect(filterRuns(runs, null, "acornd").map((item) => item.conversationId)).toEqual([
			"conv-1",
		]);
		expect(filterRuns(runs, null, "sonnet-4.5").map((item) => item.conversationId)).toEqual([
			"conv-1",
		]);
		expect(filterRuns(runs, null, "medium").map((item) => item.conversationId)).toEqual([
			"conv-1",
		]);
		expect(filterRuns(runs, null, "conv-3").map((item) => item.conversationId)).toEqual([
			"conv-3",
		]);
		expect(filterRuns(runs, "site", "budget").map((item) => item.conversationId)).toEqual([
			"conv-2",
		]);
		expect(filterRuns(runs, null, "conv-1").map((item) => item.conversationId)).toEqual([
			"conv-1",
		]);
		expect(filterRuns(runs, null, "missing")).toEqual([]);
	});

	it("falls back to all when the selected workspace disappears", () => {
		expect(resolveWorkspace("site", runs)).toBe("site");
		expect(resolveWorkspace("gone", runs)).toBeNull();
		expect(resolveWorkspace("site", [])).toBeNull();
		expect(resolveWorkspace(null, runs)).toBeNull();
	});

	it("summarizes totals, cost, workspace counts and the latest update", () => {
		expect(summarizeRuns([])).toEqual({
			total: 0,
			workspaces: [],
			totalCost: 0,
			maxUpdatedAt: 0,
		});
		expect(summarizeRuns(runs)).toEqual({
			total: 3,
			workspaces: [
				{ workspace: "acornd", count: 1 },
				{ workspace: "site", count: 2 },
			],
			totalCost: 0.52,
			maxUpdatedAt: 1_700_000_050_000,
		});
	});
});
