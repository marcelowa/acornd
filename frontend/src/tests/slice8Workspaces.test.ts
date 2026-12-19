import { describe, expect, it } from "vitest";
import type { WorkspaceEngineInfo, WorkspaceEntry } from "../bridge";
import {
	engineAvailable,
	engineChoices,
	engineDisplayName,
	engineLabel,
	engineNote,
	isPersonalWorkspace,
	memberCountLabel,
	parseCanMakeRoomState,
	selectionAfterListing,
	selectionAfterRemove,
	workspaceCreateBody,
	workspaceKind,
	workspaceMembers,
	workspaceRowSummary,
	workspaceShareable,
	workspaceStatus,
	workspaceStatusTone,
	workspaceTone,
} from "../workspaces/workspaceData";

function workspace(name: string, overrides: Partial<WorkspaceEntry> = {}): WorkspaceEntry {
	return {
		name,
		path: `/workspaces/${name}`,
		title: name,
		personal: false,
		kind: "room",
		running: true,
		status: "ready",
		...overrides,
	};
}

function engine(name: string, overrides: Partial<WorkspaceEngineInfo> = {}): WorkspaceEngineInfo {
	return {
		name,
		default: false,
		isolated: true,
		installed: true,
		version: "",
		substitutes: false,
		problem: "",
		...overrides,
	};
}

describe("workspace create body", () => {
	it("sends a trimmed title and its slug name", () => {
		expect(workspaceCreateBody("  Docs Site  ")).toEqual({
			name: "docs-site",
			title: "Docs Site",
		});
	});

	it("falls back to the workspace slug when punctuation is the whole title", () => {
		expect(workspaceCreateBody("!!!")).toEqual({ name: "workspace", title: "!!!" });
	});

	it("carries the chosen engine when there is one", () => {
		expect(workspaceCreateBody("  Docs Site  ", " youki ")).toEqual({
			name: "docs-site",
			title: "Docs Site",
			engine: "youki",
		});
		expect(workspaceCreateBody("Docs Site", "   ")).toEqual({
			name: "docs-site",
			title: "Docs Site",
		});
	});
});

describe("workspace status and summary", () => {
	it("maps ready, opening, failed and stopped to dot tones", () => {
		expect(workspaceTone("ready")).toBe("ok");
		expect(workspaceTone("opening")).toBe("run");
		expect(workspaceTone("failed")).toBe("err");
		expect(workspaceTone("stopped")).toBe("idle");
		expect(workspaceTone(undefined, true)).toBe("ok");
		expect(workspaceTone(undefined, false)).toBe("idle");
	});

	it("falls back to running when status is missing and labels tags", () => {
		expect(workspaceStatus(workspace("a", { status: "", running: false }))).toBe("stopped");
		expect(workspaceStatus(workspace("a", { status: "", running: true }))).toBe("ready");
		expect(workspaceStatusTone("ready")).toBe("ok");
		expect(workspaceStatusTone("opening")).toBe("warn");
		expect(workspaceStatusTone("failed")).toBe("warn");
		expect(workspaceStatusTone("stopped")).toBe("mute");
	});

	it("reads kind, personal, members and the row summary from the listing", () => {
		const personal = workspace("personal", {
			personal: true,
			kind: undefined,
			status: "ready",
			members: [{ email: "owner@example.com", role: "owner" }],
		});
		expect(workspaceKind(personal)).toBe("personal");
		expect(isPersonalWorkspace(personal)).toBe(true);
		expect(workspaceMembers(personal)).toEqual([{ email: "owner@example.com", role: "owner" }]);
		expect(memberCountLabel(1)).toBe("1 member");
		expect(memberCountLabel(2)).toBe("2 members");
		expect(workspaceRowSummary(personal)).toBe("personal · ready · 1 member");

		const room = workspace("room", {
			personal: false,
			kind: "room",
			status: "opening",
			members: [
				{ email: "owner@example.com", role: "owner" },
				{ email: "guest@example.com", role: "guest" },
			],
		});
		expect(workspaceKind(room)).toBe("room");
		expect(isPersonalWorkspace(room)).toBe(false);
		expect(workspaceRowSummary(room)).toBe("room · opening · 2 members");
	});
});

describe("workspace engine choices", () => {
	it("offers installed engines, names microVM, and disables only engines with a problem", () => {
		const installed = engine("bwrap", { default: true, version: "0.11.0" });
		const missing = engine("youki", {
			installed: false,
			problem: "sandbox unavailable: needs pasta",
		});
		const notOnDisk = engine("microsandbox", { installed: false });
		expect(engineAvailable(installed)).toBe(true);
		expect(engineAvailable(missing)).toBe(false);
		expect(engineAvailable(notOnDisk)).toBe(true);
		expect(engineDisplayName("microsandbox")).toBe("microVM");
		expect(engineLabel(installed)).toBe("bwrap 0.11.0");
		expect(engineLabel(missing)).toBe("youki — needs pasta");
		expect(engineLabel(notOnDisk)).toBe("microVM");
		expect(engineNote(installed)).toBe("");
		expect(engineNote(missing)).toBe("needs pasta");
		expect(engineNote(notOnDisk)).toBe("downloads on first start");
		expect(engineNote(engine("youki", { problem: "   " }))).toBe("");
		expect(engineChoices([installed, missing, notOnDisk], "bwrap")).toEqual([
			{ value: "bwrap", label: "bwrap 0.11.0", disabled: false },
			{ value: "youki", label: "youki — needs pasta", disabled: true },
			{ value: "microsandbox", label: "microVM", disabled: false },
		]);
	});

	it("keeps an unknown current engine visible and adds a default placeholder", () => {
		const bwrap = engine("bwrap");
		expect(engineChoices([bwrap], "old-engine")).toEqual([
			{ value: "bwrap", label: "bwrap", disabled: false },
			{ value: "old-engine", label: "old-engine", disabled: true },
		]);
		expect(engineChoices([bwrap], "")).toEqual([
			{ value: "", label: "default", disabled: true },
			{ value: "bwrap", label: "bwrap", disabled: false },
		]);
	});
});

describe("workspace selection", () => {
	const personal = workspace("personal", { personal: true, kind: "personal" });
	const room = workspace("acornd");
	const site = workspace("site");

	it("keeps a selected workspace by name, then prefers a new selection, then personal", () => {
		expect(selectionAfterListing([personal, room, site], "site")).toBe("site");
		expect(selectionAfterListing([personal, room, site], "gone")).toBe("personal");
		expect(selectionAfterListing([room, site], "gone")).toBe("acornd");
		expect(selectionAfterListing([personal, room], "site", "docs")).toBe("personal");
		expect(selectionAfterListing([personal, room, workspace("docs")], "site", "docs")).toBe(
			"docs",
		);
	});

	it("selects the next workspace after a remove and falls back to the end or personal", () => {
		expect(selectionAfterRemove([personal, site], "acornd", 1)).toBe("site");
		expect(selectionAfterRemove([personal, room], "site", 2)).toBe("acornd");
		expect(selectionAfterRemove([personal], "acornd", 1)).toBe("personal");
		expect(selectionAfterRemove([], "acornd", 0)).toBeNull();
		expect(selectionAfterRemove([personal, room], "missing", -1)).toBe("personal");
	});
});

describe("settings the workspace page reads from state", () => {
	it("reads can_make_room from the gateway's can table or the older field", () => {
		expect(parseCanMakeRoomState({ can: { makeRoom: false } })).toBe(false);
		expect(parseCanMakeRoomState({ can: { makeRoom: true } })).toBe(true);
		expect(parseCanMakeRoomState({ canMakeRoom: false })).toBe(false);
		expect(parseCanMakeRoomState({})).toBeUndefined();
		expect(parseCanMakeRoomState(null)).toBeUndefined();
	});

	it("shares only the active non-personal room", () => {
		const personal = workspace("personal", { personal: true, kind: "personal" });
		const room = workspace("acornd");
		const other = workspace("site");
		expect(workspaceShareable(personal, "personal")).toBe(false);
		expect(workspaceShareable(room, "site")).toBe(false);
		expect(workspaceShareable(room, "acornd")).toBe(true);
		expect(workspaceShareable(other, "acornd")).toBe(false);
	});
});
