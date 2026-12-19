import { describe, expect, it } from "vitest";
import type { UpdateRelease } from "../bridge";
import {
	BETWEEN_LIMIT,
	betweenReleases,
	notesTags,
	parseUpdateNotes,
	parseUpdateRelease,
	parseUpdateReleases,
	parseUpdateSummary,
	releaseRunsLine,
	trackBuild,
} from "../updatesData";

function release(tag: string, relation: UpdateRelease["relation"]): UpdateRelease {
	return {
		tag,
		name: tag,
		notes: "",
		publishedAt: "2026-10-13T00:00:00Z",
		prerelease: false,
		downloadSize: 1,
		workerSize: 1,
		relation,
	};
}

describe("the changes in between", () => {
	it("selects newer rows, excludes the target and caps the window", () => {
		const list = [
			release("v0.9.33", "newer"),
			release("v0.9.32", "newer"),
			release("v0.9.31", "newer"),
			release("v0.9.28", "running"),
			release("v0.9.20", "older"),
		];
		const between = betweenReleases(list, "v0.9.33", true);
		expect(between.map((item) => item.tag)).toEqual(["v0.9.32", "v0.9.31"]);
		expect(notesTags(between)).toEqual(["v0.9.32", "v0.9.31"]);
		const many = Array.from({ length: BETWEEN_LIMIT + 5 }, (_, index) =>
			release(`v1.0.${index}`, "newer"),
		);
		expect(betweenReleases(many, "v9.9.9", true)).toHaveLength(BETWEEN_LIMIT);
	});

	it("is empty when the target is not newer than the running build", () => {
		const list = [release("v0.9.33", "newer"), release("v0.9.20", "older")];
		expect(betweenReleases(list, "v0.9.20", false)).toEqual([]);
		expect(betweenReleases(undefined, "v0.9.33", true)).toEqual([]);
		expect(notesTags([])).toEqual([]);
	});

	it("asks for no empty tag", () => {
		expect(notesTags([release("v0.9.31", "newer"), release("", "newer")])).toEqual(["v0.9.31"]);
	});
});

describe("tracking the running build", () => {
	it("takes a baseline first, ignores empty sightings, and reloads on a change", () => {
		expect(trackBuild(undefined, "v0.9.20")).toEqual({
			seen: "v0.9.20",
			reload: false,
		});
		expect(trackBuild("v0.9.20", "v0.9.20")).toEqual({
			seen: "v0.9.20",
			reload: false,
		});
		expect(trackBuild("v0.9.20", "v0.9.21")).toEqual({
			seen: "v0.9.20",
			reload: true,
		});
		expect(trackBuild("v0.9.20", "")).toEqual({ seen: "v0.9.20", reload: false });
		expect(trackBuild("v0.9.20", undefined)).toEqual({
			seen: "v0.9.20",
			reload: false,
		});
	});
});

describe("parsing release documents", () => {
	it("reads a release list without trusting malformed rows", () => {
		expect(parseUpdateRelease(null)).toBeUndefined();
		expect(parseUpdateRelease({ tag: "  " })).toBeUndefined();
		expect(
			parseUpdateRelease({
				tag: " v0.15.0 ",
				name: "v0.15.0",
				notes: "notes",
				publishedAt: "2026-12-14T09:00:00Z",
				prerelease: true,
				downloadSize: 42,
				workerSize: -2,
				relation: "newer",
			}),
		).toEqual({
			tag: "v0.15.0",
			name: "v0.15.0",
			notes: "notes",
			publishedAt: "2026-12-14T09:00:00Z",
			prerelease: true,
			downloadSize: 42,
			workerSize: 0,
			relation: "newer",
		});
		expect(
			parseUpdateRelease({
				tag: "v1",
				name: "v1",
				publishedAt: "",
				prerelease: false,
				downloadSize: 0,
				workerSize: 0,
				relation: "future",
			}),
		).toMatchObject({ name: "v1", relation: "unknown" });
		expect(
			parseUpdateReleases({
				releases: [release("v1", "newer"), { tag: "" }],
			}).map((item) => item.tag),
		).toEqual(["v1"]);
		expect(parseUpdateReleases(null)).toEqual([]);
	});

	it("reads notes by tag and the stream summary", () => {
		expect(parseUpdateNotes({ notes: { v1: "one", v2: 4 } })).toEqual({ v1: "one" });
		expect(parseUpdateNotes({ v1: "one" })).toEqual({ v1: "one" });
		expect(parseUpdateNotes(null)).toEqual({});
		expect(parseUpdateSummary(null)).toBeUndefined();
		expect(parseUpdateSummary({ current: "v1" })).toEqual({
			current: "v1",
			latest: "",
			available: false,
			failed: "",
			restartRequired: false,
		});
		expect(
			parseUpdateSummary({
				current: "v1",
				latest: "v2",
				available: true,
				failed: "",
				restartRequired: true,
			}),
		).toEqual({
			current: "v1",
			latest: "v2",
			available: true,
			failed: "",
			restartRequired: true,
		});
	});

	it("names the runs an install would interrupt", () => {
		expect(
			releaseRunsLine([
				{ workspace: "acornd", runs: 2 },
				{ workspace: "site", runs: 1 },
			]),
		).toBe("3 runs are live across acornd (2), site (1) · installing asks first");
		expect(releaseRunsLine([{ workspace: "acornd", runs: 1 }])).toBe(
			"1 run is live across acornd (1) · installing asks first",
		);
	});
});
