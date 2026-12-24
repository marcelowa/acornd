import { describe, expect, it } from "vitest";
import type { SecretMeta } from "../bridge";
import { createPreviewBridge } from "../bridgePreview";
import {
	formatBytes,
	formatClock,
	formatCurrency,
	formatRelativeTime,
	formatUpdatedTime,
	parseAgentsData,
	parseDefaultsState,
	parsePeopleAnswer,
	parsePersonLinkAnswer,
	parseRunsAnswer,
	parseSecretsAnswer,
	parseUpdateStatus,
	parseWorkspacesListing,
	parseWorkspaceSupportPreview,
	secretDelivery,
	workspaceSlug,
} from "../slice8Data";

describe("workspace listing parsing", () => {
	it("returns empty safe defaults for missing or malformed input", () => {
		expect(parseWorkspacesListing(null)).toEqual({
			workspacesDir: "",
			workspaces: [],
			engines: [],
		});
		expect(
			parseWorkspacesListing({ workspaces: "bad", engines: [null, { name: "" }] }),
		).toEqual({
			workspacesDir: "",
			workspaces: [],
			engines: [],
		});
	});

	it("parses workspaces, members, booleans and engines", () => {
		const parsed = parseWorkspacesListing({
			workspacesDir: "/srv/workspaces",
			workspaces: [
				{
					name: "personal",
					path: "/srv/workspaces/personal",
					title: "Personal",
					personal: true,
					kind: "personal",
					members: ["marcelo@waisman.dev"],
					keep_alive: true,
					running: true,
					can_administer: true,
				},
				{
					name: "acornd",
					path: "/srv/workspaces/acornd",
					title: "acornd",
					kind: "room",
					members: [
						{ email: "marcelo@waisman.dev", role: "owner" },
						{ email: "sofia@example.com", role: "guest" },
						{ email: "sofia@example.com", role: "guest" },
					],
					engine: "bwrap",
					private: true,
					status: "ready",
				},
				{ title: "missing name" },
			],
			engines: [
				{
					name: "bwrap",
					default: true,
					isolated: true,
					installed: true,
					version: "0.11.0",
					substitutes: true,
				},
				{
					name: "microsandbox",
					isolated: false,
					installed: false,
					problem: "needs /dev/kvm",
				},
			],
		});
		expect(parsed.workspacesDir).toBe("/srv/workspaces");
		expect(parsed.workspaces.map((item) => item.name)).toEqual(["personal", "acornd"]);
		expect(parsed.workspaces[0]).toMatchObject({
			personal: true,
			kind: "personal",
			members: [{ email: "marcelo@waisman.dev", role: "guest" }],
			keep_alive: true,
			disable_devices: false,
			running: true,
			status: "ready",
		});
		expect(parsed.workspaces[1]).toMatchObject({
			personal: false,
			kind: "room",
			members: [
				{ email: "marcelo@waisman.dev", role: "owner" },
				{ email: "sofia@example.com", role: "guest" },
			],
			engine: "bwrap",
			private: true,
			running: false,
			status: "ready",
		});
		expect(parsed.engines).toEqual([
			{
				name: "bwrap",
				default: true,
				isolated: true,
				installed: true,
				version: "0.11.0",
				substitutes: true,
				problem: "",
			},
			{
				name: "microsandbox",
				default: false,
				isolated: false,
				installed: false,
				version: "",
				substitutes: false,
				problem: "needs /dev/kvm",
			},
		]);
	});
});

describe("support, runs, agents, defaults, secrets, people and updates", () => {
	it("parses a support preview and files", () => {
		expect(parseWorkspaceSupportPreview(null)).toEqual({
			workspace: "",
			created: "",
			files: [],
			redactions: [],
			warnings: [],
		});
		const parsed = parseWorkspaceSupportPreview({
			workspace: "acornd",
			created: "2026-12-17T14:02:11Z",
			files: [
				{ name: "worker.log", size: 210000 },
				{ size: 10 },
				{ name: "state.json", size: -5 },
			],
			redactions: ["tokens", 7],
			warnings: ["one log was large"],
		});
		expect(parsed).toEqual({
			workspace: "acornd",
			created: "2026-12-17T14:02:11Z",
			files: [
				{ name: "worker.log", size: 210000 },
				{ name: "state.json", size: 0 },
			],
			redactions: ["tokens"],
			warnings: ["one log was large"],
		});
	});

	it("parses runs and skips rows without a conversation id", () => {
		expect(parseRunsAnswer(null)).toEqual({ runs: [] });
		const parsed = parseRunsAnswer({
			runs: [
				{
					workspace: "acornd",
					conversationId: "1",
					title: "Refactor the SSE hub",
					running: true,
					updatedAt: 1700000000000,
					tokens: 12300,
					cost: 0.42,
					model: "sonnet-4.5",
					thinking: "medium",
				},
				{ workspace: "site", title: "missing id" },
				{ workspace: "site", conversationId: "2", title: "  ", cost: 0.19 },
			],
		});
		expect(parsed.runs.map((row) => row.conversationId)).toEqual(["1", "2"]);
		expect(parsed.runs[0]).toMatchObject({
			workspace: "acornd",
			title: "Refactor the SSE hub",
			running: true,
			tokens: 12300,
			cost: 0.42,
			model: "sonnet-4.5",
			thinking: "medium",
			parent: undefined,
		});
		expect(parsed.runs[1]).toMatchObject({
			title: "Untitled",
			running: false,
			updatedAt: 0,
			tokens: 0,
			cost: 0.19,
		});
	});

	it("parses agents, skills, guards and layer traces", () => {
		expect(parseAgentsData(null)).toEqual({ defaults: [], skills: [], agents: [] });
		const parsed = parseAgentsData({
			defaults: [
				{ layer: "global", path: "/defaults.json", contributes: { thinking: "medium" } },
			],
			skills: [{ name: "go-tests", description: "Run tests" }, { description: "no name" }],
			agents: [
				{
					name: "reviewer",
					description: "Reads diffs",
					source: "agents/reviewer.md",
					layer: "global",
					resolved: {
						name: "reviewer",
						model: "sonnet-4.5",
						thinking: "high",
						skills: ["go-tests", 7],
						allowTools: ["read", "bash"],
						denyTools: ["edit"],
						guards: [
							{
								tool: "bash",
								arg: "command",
								pattern: "git push",
								reason: "never push",
							},
							{ tool: "read" },
						],
						layers: [{ layer: "global", path: "agents/reviewer.md" }],
					},
				},
				{ source: "missing name" },
			],
		});
		expect(parsed.defaults).toEqual([
			{ layer: "global", path: "/defaults.json", contributes: { thinking: "medium" } },
		]);
		expect(parsed.skills).toEqual([{ name: "go-tests", description: "Run tests" }]);
		expect(parsed.agents).toHaveLength(1);
		expect(parsed.agents[0]?.resolved).toMatchObject({
			name: "reviewer",
			model: "sonnet-4.5",
			thinking: "high",
			skills: ["go-tests"],
			allowTools: ["read", "bash"],
			denyTools: ["edit"],
			guards: [
				{
					tool: "bash",
					arg: "command",
					pattern: "git push",
					outside: false,
					reason: "never push",
				},
				{ tool: "read", arg: "", pattern: undefined, outside: false, reason: "" },
			],
			layers: [{ layer: "global", path: "agents/reviewer.md", contributes: undefined }],
		});
	});

	it("parses defaults state from a raw gateway state and reads back a canonical answer", () => {
		const raw = {
			workspaceDefaults: { thinking: "low" },
			installDefaults: {
				model: { provider: "anthropic", modelId: "sonnet-4.5" },
				thinking: "medium",
				agent: "general",
			},
			defaultModel: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "low" },
			defaultThinking: "low",
			defaultAgent: "general",
			defaultsOrigin: { model: "install", thinking: "workspace", agent: "install" },
			defaults: [{ layer: "global", path: "/defaults.json" }],
			agents: [{ name: "general", source: "built-in", layer: "built-in" }, {}],
			skills: [{ name: "go-tests", description: "Run tests" }],
			admin: true,
			role: "owner",
			can: { makeRoom: true },
		};
		const parsed = parseDefaultsState(raw);
		expect(parsed).toMatchObject({
			workspaceDefaults: { thinking: "low", model: undefined },
			installDefaults: {
				model: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: undefined },
				thinking: "medium",
				agent: "general",
			},
			defaultModel: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "low" },
			defaultThinking: "low",
			defaultAgent: "general",
			origins: { model: "install", thinking: "workspace", agent: "install" },
			agents: [{ name: "general", source: "built-in", layer: "built-in" }],
			skills: [{ name: "go-tests", description: "Run tests" }],
			admin: true,
			role: "owner",
			canMakeRoom: true,
		});
		expect(parseDefaultsState(parsed)).toEqual(parsed);
		expect(parseDefaultsState(null)).toEqual({
			workspaceDefaults: { model: undefined, thinking: undefined, agent: undefined },
			installDefaults: { model: undefined, thinking: undefined, agent: undefined },
			defaultModel: undefined,
			defaultThinking: "",
			defaultAgent: "",
			origins: { model: undefined, thinking: undefined, agent: undefined },
			defaults: [],
			agents: [],
			skills: [],
			admin: false,
			role: undefined,
			canMakeRoom: false,
		});
	});

	it("parses secrets with override flags and people records", () => {
		expect(parseSecretsAnswer(null)).toEqual({
			workspace: undefined,
			global: [],
			own: [],
			effective: [],
		});
		const parsed = parseSecretsAnswer({
			workspace: { name: "acornd", path: "/srv/workspaces/acornd" },
			global: [
				{
					name: "GITHUB_TOKEN",
					description: "push",
					scope: "global",
					hosts: ["api.github.com"],
					substitution: { headers: false, query: false, body: false },
					allowEnv: true,
					rotatedAt: "2026-12-10T09:00:00Z",
					overridden: true,
				},
				{ description: "missing name" },
			],
			own: [
				{
					name: "NPM_TOKEN",
					description: "publish",
					scope: "workspace",
					workspace: "/srv/workspaces/acornd",
					substitution: { headers: true },
					allowEnv: false,
					rotatedAt: "2026-12-12T15:45:00Z",
					overrides: true,
				},
			],
			effective: [
				{
					name: "NPM_TOKEN",
					description: "publish",
					scope: "workspace",
					source: "workspace",
					hosts: "bad",
					allowEnv: false,
					rotatedAt: "2026-12-12T15:45:00Z",
				},
			],
		});
		expect(parsed.workspace).toEqual({ name: "acornd", path: "/srv/workspaces/acornd" });
		expect(parsed.global).toHaveLength(1);
		expect(parsed.global[0]).toMatchObject({
			name: "GITHUB_TOKEN",
			hosts: ["api.github.com"],
			allowEnv: true,
			overridden: true,
			overrides: false,
		});
		expect(parsed.own[0]).toMatchObject({
			name: "NPM_TOKEN",
			substitution: { headers: true, query: false, body: false },
			overrides: true,
		});
		expect(parsed.effective[0]).toMatchObject({
			name: "NPM_TOKEN",
			hosts: [],
			source: "workspace",
		});

		expect(parsePeopleAnswer(null)).toEqual({ people: [] });
		const people = parsePeopleAnswer({
			people: [
				{
					email: "marcelo@waisman.dev",
					name: "Marcelo",
					role: "admin",
					state: "active",
					models: [],
					can_create: true,
					has_password: true,
					passkeys: [{ name: "Laptop", created: "2026-12-23T12:00:00Z" }, 7],
					link: { kind: "reset", expires: "2026-12-24T12:00:00Z", hash: "secret" },
				},
				{ email: "sofia@example.com", models: ["anthropic/sonnet-4.5", 7] },
				{ name: "missing email" },
			],
		});
		expect(people.people).toHaveLength(2);
		expect(people.people[0]).toMatchObject({
			email: "marcelo@waisman.dev",
			name: "Marcelo",
			role: "admin",
			state: "active",
			can_create: true,
			has_password: true,
			passkeys: [{ name: "Laptop", created: "2026-12-23T12:00:00Z" }],
			link: { kind: "reset", expires: "2026-12-24T12:00:00Z" },
		});
		expect(people.people[1]).toMatchObject({
			email: "sofia@example.com",
			role: "member",
			state: "invited",
			models: ["anthropic/sonnet-4.5"],
			can_create: false,
			has_password: false,
		});
		expect(people.people[1]?.link).toBeUndefined();
		const linkAnswer = parsePersonLinkAnswer({
			people: [],
			url: "/invite#ABCDEFGH23456789",
			code: "ABCD-EFGH-2345-6789",
			expires: "2026-12-24T12:00:00Z",
		});
		expect(linkAnswer).toEqual({
			people: [],
			url: "/invite#ABCDEFGH23456789",
			code: "ABCD-EFGH-2345-6789",
			expires: "2026-12-24T12:00:00Z",
		});
	});

	it("parses update status, active runs and backups", () => {
		expect(parseUpdateStatus(null)).toEqual({
			current: "",
			latest: "",
			notes: "",
			channel: "",
			autoCheck: false,
			checking: false,
			downloadSize: 0,
			workerSize: 0,
			available: false,
			failed: "",
			restartRequired: false,
			backups: [],
			runsActive: false,
			runs: [],
		});
		const parsed = parseUpdateStatus({
			current: "v0.14.2",
			latest: "v0.14.4",
			notes: "notes",
			channel: "releases",
			autoCheck: true,
			checking: false,
			downloadSize: 42000000,
			workerSize: 12000000,
			available: true,
			failed: "",
			restartRequired: true,
			backups: [{ path: "/tmp/backup" }],
			runsActive: true,
			runs: [{ workspace: "acornd", runs: 2 }, { runs: 1 }, { workspace: "site", runs: -1 }],
		});
		expect(parsed).toMatchObject({
			current: "v0.14.2",
			latest: "v0.14.4",
			autoCheck: true,
			downloadSize: 42000000,
			available: true,
			restartRequired: true,
			backups: [{ path: "/tmp/backup" }],
			runsActive: true,
		});
		expect(parsed.runs).toEqual([
			{ workspace: "acornd", runs: 2 },
			{ workspace: "site", runs: 0 },
		]);
	});
});

describe("slice 8 helpers", () => {
	it("chooses secret delivery from substitution locations", () => {
		const base: SecretMeta = {
			name: "TOKEN",
			description: "token",
			scope: "global",
			allowEnv: true,
			rotatedAt: "2026-12-10T09:00:00Z",
		};
		expect(secretDelivery(base)).toBe("env");
		expect(
			secretDelivery({
				...base,
				substitution: { headers: false, query: false, body: false },
			}),
		).toBe("env");
		expect(
			secretDelivery({
				...base,
				substitution: { headers: false, query: true, body: false },
			}),
		).toBe("substitute");
		expect(
			secretDelivery({
				...base,
				substitution: { headers: true, query: false, body: false },
			}),
		).toBe("substitute");
	});

	it("formats bytes, currency, clock, relative time and workspace slugs", () => {
		expect(formatBytes(0)).toBe("0 B");
		expect(formatBytes(999)).toBe("999 B");
		expect(formatBytes(1000)).toBe("1 KB");
		expect(formatBytes(210000)).toBe("210 KB");
		expect(formatBytes(1200000)).toBe("1.2 MB");
		expect(formatBytes(Number.NaN)).toBe("0 B");

		expect(formatCurrency(0.42)).toBe("$0.42");
		expect(formatCurrency(0)).toBe("$0.00");
		expect(formatCurrency(1.2)).toBe("$1.20");
		expect(formatCurrency(Number.NaN)).toBe("$0.00");

		const local = new Date(2026, 0, 2, 14, 2, 11).getTime();
		expect(formatClock(local)).toBe("14:02:11");
		expect(formatClock(Number.NaN)).toBe("");

		const now = 1_800_000_000_000;
		expect(formatRelativeTime(now - 10_000, now)).toBe("now");
		expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m");
		expect(formatRelativeTime(now - (2 * 3_600_000 + 5 * 60_000), now)).toBe("2h 5m");
		expect(formatRelativeTime(now - 2 * 3_600_000, now)).toBe("2h");
		expect(formatRelativeTime(Date.UTC(2026, 0, 1, 12), now)).toBe("2026-01-01");
		expect(formatRelativeTime(0, now)).toBe("");
		expect(formatUpdatedTime(now - 60_000, now)).toBe("1m");

		expect(workspaceSlug("Budget page: images")).toBe("budget-page-images");
		expect(workspaceSlug("  Acornd  ")).toBe("acornd");
		expect(workspaceSlug("!!!")).toBe("workspace");
	});
});

describe("preview slice 8 bridge", () => {
	it("serves seeded data and mutates in memory without errors", async () => {
		const bridge = createPreviewBridge();
		const listing = await bridge.workspaceListing();
		expect(listing.workspaces.map((workspace) => workspace.name)).toEqual([
			"personal",
			"acornd",
			"site",
		]);
		const created = await bridge.createWorkspace({ name: "docs", title: "Docs" });
		expect(created.workspaces.some((workspace) => workspace.name === "docs")).toBe(true);
		const updated = await bridge.updateWorkspace("docs", { keep_alive: true });
		expect(updated.workspaces.find((workspace) => workspace.name === "docs")?.keep_alive).toBe(
			true,
		);
		const invited = await bridge.addWorkspaceMember("docs", "ana@example.com");
		expect(invited.workspaces.find((workspace) => workspace.name === "docs")?.members).toEqual([
			{ email: "marcelo@waisman.dev", role: "owner" },
			{ email: "ana@example.com", role: "guest" },
		]);
		const removed = await bridge.removeWorkspaceMember("docs", "ana@example.com");
		expect(
			removed.workspaces.find((workspace) => workspace.name === "docs")?.members,
		).toHaveLength(1);
		await bridge.removeWorkspace("docs");
		expect((await bridge.workspaceListing()).workspaces.some((w) => w.name === "docs")).toBe(
			false,
		);

		expect((await bridge.workspaceSupportPreview("acornd")).workspace).toBe("acornd");
		expect((await bridge.downloadWorkspaceSupport("acornd")).path).toContain("acornd");
		expect((await bridge.listRuns()).runs.every((run) => run.running)).toBe(true);

		const model = await bridge.setWorkspaceDefaultModel("acornd", "openai", "gpt-5.2");
		expect(model.workspaceDefaults.model).toMatchObject({
			provider: "openai",
			modelId: "gpt-5.2",
		});
		expect(model.origins.model).toBe("workspace");
		expect((await bridge.setWorkspaceDefaultThinking("acornd", "high")).defaultThinking).toBe(
			"high",
		);
		expect((await bridge.setWorkspaceDefaultAgent("acornd", "reviewer")).defaultAgent).toBe(
			"reviewer",
		);
		expect((await bridge.workspaceAgents("acornd")).agents).toHaveLength(2);
		expect((await bridge.reloadAgents("acornd")).agents).toHaveLength(2);

		const secrets = await bridge.listSecrets("acornd");
		expect(secrets.effective.some((secret) => secret.name === "GITHUB_TOKEN")).toBe(true);
		await bridge.putSecret("acornd", "workspace", {
			name: "SENTRY_DSN",
			description: "error reports",
			hosts: ["sentry.io"],
			substitution: { headers: true },
		});
		const afterPut = await bridge.listSecrets("acornd");
		expect(afterPut.own.map((secret) => secret.name)).toContain("SENTRY_DSN");
		await bridge.rotateSecret("acornd", "workspace", "SENTRY_DSN", "new-value");
		await bridge.deleteSecret("acornd", "workspace", "SENTRY_DSN");
		expect((await bridge.listSecrets("acornd")).own.map((secret) => secret.name)).not.toContain(
			"SENTRY_DSN",
		);

		const people = await bridge.listPeople();
		expect(people.people.map((person) => person.name)).toEqual(["Marcelo", "Sofia", "Guest"]);
		const added = await bridge.addPerson({ email: "ana@example.com", name: "Ana" });
		expect(added.people.some((person) => person.email === "ana@example.com")).toBe(true);
		expect(
			(await bridge.revokePerson("ana@example.com")).people.find(
				(person) => person.email === "ana@example.com",
			)?.state,
		).toBe("revoked");
		expect(
			(await bridge.restorePerson("ana@example.com")).people.find(
				(person) => person.email === "ana@example.com",
			)?.state,
		).toBe("invited");
		expect(
			(await bridge.setPersonModels("ana@example.com", ["anthropic/sonnet-4.5"])).people.find(
				(person) => person.email === "ana@example.com",
			)?.models,
		).toEqual(["anthropic/sonnet-4.5"]);
		expect(
			(await bridge.setPersonCanCreate("ana@example.com", false)).people.find(
				(person) => person.email === "ana@example.com",
			)?.can_create,
		).toBe(false);

		const status = await bridge.updateStatus();
		expect(status.latest).toBe("v0.14.4");
		expect((await bridge.checkUpdate()).available).toBe(true);
		expect((await bridge.setUpdateSettings({ autoCheck: false })).autoCheck).toBe(false);
		const applied = await bridge.applyUpdate({ drain: "wait" });
		expect(applied.restartRequired).toBe(true);
		expect(applied.runsActive).toBe(false);
		expect((await bridge.rollbackUpdate()).restartRequired).toBe(false);
		expect(await bridge.restartUpdate()).toEqual({ restarting: true });
	});
});
