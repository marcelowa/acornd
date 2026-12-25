import { describe, expect, it } from "vitest";
import {
	authenticatedModelProviders,
	applyWorkspaceStatus,
	formatConversationCost,
	formatDraftStamp,
	groupConversations,
	inheritedPinLabel,
	markWorkspaceOpening,
	mergeEntries,
	mergeWorkspaceLists,
	nextPendingRun,
	openingWorkspace,
	parseCompactPreview,
	parseDraft,
	parseEntries,
	parseFrameData,
	parseInherited,
	parseWorkspaceList,
	parseWorkspaceState,
	parseWorkspaceStatus,
	thinkingLevelsFor,
	workspaceNameAfterListing,
} from "../gatewayData";

describe("gateway data parsing", () => {
	it("parses a state document tolerantly", () => {
		const parsed = parseWorkspaceState(
			{
				workspace: {
					name: "personal",
					title: "Home",
					running: true,
					status: "ready",
				},
				workspaces: [
					{ name: "personal", title: "Home", kind: "personal", personal: true },
					{ name: "team", title: "Team", kind: "room", running: true, status: "opening" },
				],
				conversations: [
					{ id: 7, title: "First", root: true, hidden: false, running: true, cost: 1.2 },
					{ id: 8, title: "  ", hidden: true },
					{ title: "missing id" },
				],
				conversation: { id: 7, title: "First" },
			},
			"personal",
		);
		expect(parsed.workspace).toMatchObject({
			name: "personal",
			title: "Home",
			kind: "personal",
			personal: true,
			running: true,
			status: "ready",
		});
		expect(parsed.workspaces.map((workspace) => workspace.name)).toEqual(["personal", "team"]);
		expect(parsed.workspaces[1]).toMatchObject({
			kind: "room",
			status: "opening",
			running: true,
		});
		expect(parsed.conversations).toHaveLength(2);
		expect(parsed.conversations[0]).toMatchObject({
			id: "7",
			title: "First",
			running: true,
			cost: 1.2,
		});
		expect(parsed.conversations[1]).toMatchObject({ id: "8", title: "Untitled", hidden: true });
		expect(parsed.activeConversationId).toBe("7");
	});

	it("parses entries and skips malformed records", () => {
		const entries = parseEntries([
			{ id: 1, kind: "acornd.message", model: [{ content: "hello" }] },
			{ id: "bad", kind: "acornd.message" },
			{ id: 2, kind: "" },
			null,
			{ id: 3, kind: "acornd.notice", data: { text: "note" } },
		]);
		expect(entries.map((entry) => entry.id)).toEqual([1, 3]);
		expect(entries[1]?.data?.text).toBe("note");
	});

	it("reads a paged frame with its before cursor and live tools", () => {
		const frame = parseFrameData({
			type: "view",
			conversationId: "long",
			value: {
				entries: [{ id: 101, kind: "acornd.message", model: [{ content: "newest" }] }],
				before: 100,
				docs: {
					"pi.live": {
						tools: [{ callId: "c1", name: "rg", status: "running", output: "match" }],
					},
				},
			},
		});
		expect(frame.conversationId).toBe("long");
		expect(frame.before).toBe("100");
		expect(frame.entries.map((entry) => entry.id)).toEqual([101]);
		expect(frame.docs?.["pi.live"]?.tools?.[0]).toEqual({
			callId: "c1",
			name: "rg",
			status: "running",
			output: "match",
		});
		expect(
			parseFrameData({ value: { entries: [], docs: { "pi.live": { tools: "bad" } } } }).docs,
		).toBeUndefined();
	});

	it("merges pages and live frames by id without duplicates", () => {
		const merged = mergeEntries(
			parseEntries([
				{ id: 3, kind: "acornd.message", model: [{ content: "three" }] },
				{ id: 1, kind: "acornd.message", model: [{ content: "one" }] },
			]),
			parseEntries([
				{ id: 2, kind: "acornd.message", model: [{ content: "two" }] },
				{ id: 3, kind: "acornd.message", model: [{ content: "three" }] },
				{ id: 4, kind: "acornd.message", model: [{ content: "four" }] },
			]),
		);
		expect(merged.map((entry) => entry.id)).toEqual([1, 2, 3, 4]);
	});

	it("groups conversations and formats cost", () => {
		const now = Date.now();
		const groups = groupConversations([
			{
				id: "a",
				title: "Today",
				root: true,
				hidden: false,
				running: false,
				unread: false,
				lastEntryId: undefined,
				updatedAt: now,
				tokens: 0,
				cost: 1.2,
				parent: undefined,
			},
			{
				id: "b",
				title: "Hidden",
				root: true,
				hidden: true,
				running: false,
				unread: false,
				lastEntryId: undefined,
				updatedAt: now,
				tokens: 0,
				cost: 0,
				parent: undefined,
			},
			{
				id: "c",
				title: "Older",
				root: true,
				hidden: false,
				running: false,
				unread: false,
				lastEntryId: undefined,
				updatedAt: 0,
				tokens: 0,
				cost: 0.01,
				parent: undefined,
			},
		]);
		expect(groups.map((group) => group.label)).toEqual(["Today", "Older"]);
		expect(groups[0]?.items.map((item) => item.id)).toEqual(["a"]);
		expect(groups[1]?.items.map((item) => item.id)).toEqual(["c"]);
		expect(formatConversationCost(1.2)).toBe("$1.20");
	});

	it("groups conversations by today, yesterday, this week and older, newest first", () => {
		const now = new Date(2026, 11, 18, 12, 0, 0);
		const at = (daysAgo: number): number =>
			new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 10).getTime();
		const make = (id: string, daysAgo: number | undefined) => ({
			id,
			title: id,
			root: true,
			hidden: false,
			running: false,
			unread: false,
			lastEntryId: undefined,
			updatedAt: daysAgo === undefined ? undefined : at(daysAgo),
			tokens: 0,
			cost: 0,
			parent: undefined,
		});
		const groups = groupConversations(
			[
				make("old", 12),
				make("today", 0),
				make("week", 5),
				make("yesterday", 1),
				make("undated", undefined),
			],
			now,
		);
		expect(groups.map((group) => group.label)).toEqual([
			"Today",
			"Yesterday",
			"This week",
			"Older",
			"",
		]);
		expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
			["today"],
			["yesterday"],
			["week"],
			["old"],
			["undated"],
		]);
	});

	it("parses workspace lists and merges opening status and stage", () => {
		const listed = parseWorkspaceList({
			workspacesDir: "/workspaces",
			workspaces: [
				{
					name: "personal",
					title: "Personal",
					kind: "personal",
					personal: true,
					running: true,
					status: "ready",
				},
				{ name: "team", title: "Team room", kind: "room", status: "stopped" },
				{ title: "no name" },
			],
		});
		expect(listed.map((item) => item.name)).toEqual(["personal", "team"]);
		expect(listed[1]).toMatchObject({ title: "Team room", kind: "room", status: "stopped" });

		const opening = openingWorkspace("team", listed[1]);
		expect(opening).toMatchObject({ status: "opening", running: false, stage: undefined });
		const withStage = applyWorkspaceStatus(
			opening,
			parseWorkspaceStatus({ status: "opening", stage: "pulling image" }),
		);
		expect(withStage).toMatchObject({ status: "opening", stage: "pulling image" });
		const ready = applyWorkspaceStatus(withStage, parseWorkspaceStatus({ status: "ready" }));
		expect(ready).toMatchObject({ status: "ready", running: true, stage: "pulling image" });
		const failed = applyWorkspaceStatus(
			withStage,
			parseWorkspaceStatus({ status: "failed", error: "no disk" }),
		);
		expect(failed).toMatchObject({ status: "failed", error: "no disk", stage: undefined });
		const marked = markWorkspaceOpening(opening);
		expect(marked.status).toBe("opening");

		const merged = mergeWorkspaceLists([], listed, "team", true);
		expect(merged.map((item) => item.name)).toEqual(["personal", "team"]);
		expect(merged[1]).toMatchObject({ status: "opening", running: false });
		const updated = mergeWorkspaceLists(
			merged,
			[listed[0]!, { ...listed[1]!, status: "opening", stage: "waking" }],
			"team",
			true,
		);
		expect(updated[1]).toMatchObject({ status: "opening", stage: "waking" });
		const settled = mergeWorkspaceLists(updated, listed, "team", false);
		expect(settled[1]?.status).toBe("opening");
	});

	it("falls back to the caller's personal workspace when the remembered name is not listed", () => {
		const listed = parseWorkspaceList({
			workspaces: [
				{ name: "ilansr", title: "Personal", kind: "personal", personal: true },
				{ name: "team", title: "Team", kind: "room" },
			],
		});
		expect(workspaceNameAfterListing(listed, "personal")).toBe("ilansr");
		expect(workspaceNameAfterListing(listed, "ilansr")).toBe("ilansr");
		expect(workspaceNameAfterListing(listed, "team")).toBe("team");
		expect(workspaceNameAfterListing(listed.slice(1), "personal")).toBe("team");
		expect(workspaceNameAfterListing([], "personal")).toBe("personal");
	});

	it("parses draft, inheritance, agents, permissions, subagent and requested thinking", () => {
		const parsed = parseWorkspaceState(
			{
				workspace: { name: "personal" },
				conversations: [{ id: "c1", title: "First" }],
				conversation: { id: "c1", title: "First" },
				agent: {
					provider: "anthropic",
					modelId: "sonnet-4.5",
					thinkingLevel: "medium",
					thinkingRequested: "max",
					definition: "general",
				},
				inherited: { model: false, thinking: true, agent: false },
				subagent: true,
				can: {
					makeRoom: false,
					create: true,
					fork: false,
					hide: true,
					rename: false,
					model: true,
					administer: false,
				},
				resolved: { name: "general" },
				agents: [
					{
						name: "general",
						description: "default",
						source: "built-in",
						layer: "global",
					},
					{ name: "reviewer", source: "workspace" },
					{ name: "" },
				],
				draft: {
					text: "half typed",
					updatedAt: 1700000000001,
					attachments: [
						{ id: "a1", name: "notes.md", size: 3, mime: "text/markdown" },
						{ name: "bad" },
					],
				},
			},
			"personal",
		);
		expect(parsed.agent).toMatchObject({
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
			thinkingRequested: "max",
			definition: "general",
		});
		expect(parsed.inherited).toEqual({ model: false, thinking: true, agent: false });
		expect(parsed.subagent).toBe(true);
		expect(parsed.can).toEqual({
			makeRoom: false,
			create: true,
			fork: false,
			hide: true,
			rename: false,
			model: true,
			administer: false,
		});
		expect(parsed.resolvedAgentName).toBe("general");
		expect(parsed.agents.map((agent) => agent.name)).toEqual(["general", "reviewer"]);
		expect(parsed.draft).toEqual({
			text: "half typed",
			attachments: [{ id: "a1", name: "notes.md", size: 3, mime: "text/markdown" }],
			updatedAt: 1700000000001,
		});
	});

	it("parses draft helpers tolerantly and parses compact previews", () => {
		expect(parseDraft(undefined)).toBeUndefined();
		expect(parseDraft({ updatedAt: 5 })).toEqual({
			text: "",
			attachments: [],
			updatedAt: 5,
		});
		expect(parseInherited(undefined)).toEqual({
			model: false,
			thinking: false,
			agent: false,
		});
		expect(parseInherited({ model: true, thinking: "yes" })).toEqual({
			model: true,
			thinking: false,
			agent: false,
		});
		expect(parseCompactPreview({ conversationId: "c1", entries: 4, turns: 2 })).toEqual({
			conversationId: "c1",
			entries: 4,
			turns: 2,
		});
		expect(parseCompactPreview({ entries: "bad" })).toEqual({
			conversationId: "",
			entries: 0,
			turns: 0,
		});
		const stamp = Date.UTC(2026, 0, 2, 14, 2);
		expect(formatDraftStamp(stamp)).toMatch(/^\d{2}:\d{2}$/);
	});

	it("chooses authenticated model providers, thinking levels and inherit labels", () => {
		const list = [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: true,
				authTypes: ["api_key" as const],
				models: [
					{
						id: "sonnet-4.5",
						name: "sonnet-4.5",
						thinkingLevels: ["off", "low", "high"],
					},
				],
			},
			{
				id: "unused",
				name: "Unused",
				authenticated: false,
				authTypes: [],
				models: [{ id: "hidden", name: "hidden" }],
			},
		];
		expect(authenticatedModelProviders(list).map((provider) => provider.id)).toEqual([
			"anthropic",
		]);
		expect(thinkingLevelsFor(list, "anthropic", "sonnet-4.5")).toEqual(["off", "low", "high"]);
		expect(thinkingLevelsFor(list, "missing", "model")).toEqual([]);
		expect(inheritedPinLabel({ model: true, thinking: true, agent: true })).toBe(
			"inherits install",
		);
		expect(inheritedPinLabel({ model: false, thinking: true, agent: true })).toBe("pinned");
	});

	it("tracks the optimistic run until the backend confirms and ends it", () => {
		expect(nextPendingRun(null, true)).toBeNull();
		const pending = { confirmed: false, falseCount: 0 };
		expect(nextPendingRun(pending, undefined)).toBe(pending);
		expect(nextPendingRun(pending, false)).toEqual({ confirmed: false, falseCount: 1 });
		expect(nextPendingRun(pending, true)).toEqual({ confirmed: true, falseCount: 0 });
		const confirmed = { confirmed: true, falseCount: 0 };
		expect(nextPendingRun(confirmed, true)).toBe(confirmed);
		expect(nextPendingRun(confirmed, false)).toBeNull();
		expect(nextPendingRun({ confirmed: false, falseCount: 1 }, false)).toBeNull();
	});
});
