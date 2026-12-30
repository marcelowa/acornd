import { describe, expect, it } from "vitest";
import type { DefaultsState, Person, SecretsAnswer, UpdateStatus } from "../bridge";
import {
	deriveScopeChain,
	formatTraceContributes,
	normaliseSecretNameInput,
	parseHostsInput,
	personMayRun,
	personModelsLabel,
	personSeenLine,
	personSummaryLine,
	secretCount,
	secretDeliveryTag,
	secretLocations,
	secretLocationsLabel,
	secretScope,
	splitSecretHosts,
	updateRunSummary,
	validSecretName,
} from "../settings/settingsData";

describe("settings slice 8 helpers", () => {
	it("labels personal models without turning an empty list into none", () => {
		const admin: Person = {
			email: "marcelo@waisman.dev",
			role: "admin",
			state: "active",
			models: [],
		};
		const memberWithoutList: Person = {
			email: "ana@example.com",
			role: "member",
			state: "invited",
			models: [],
		};
		const narrowed: Person = {
			email: "sofia@example.com",
			role: "member",
			state: "active",
			models: ["anthropic/sonnet-4.5", "openai/gpt-5.2"],
		};
		expect(personModelsLabel(admin)).toBe("all models");
		expect(personModelsLabel(memberWithoutList)).toBe("all models");
		expect(personModelsLabel(narrowed)).toBe("anthropic/sonnet-4.5, openai/gpt-5.2");
		expect(personModelsLabel({ ...admin, role: "member", models: undefined })).toBe(
			"all models",
		);
	});

	it("summarises active runs from the status document", () => {
		const base: UpdateStatus = {
			runsActive: true,
			runs: [
				{ workspace: "acornd", runs: 2 },
				{ workspace: "site", runs: 1 },
			],
		};
		expect(updateRunSummary(base)).toBe("3 runs across acornd, site");
		expect(updateRunSummary({ ...base, runsActive: false })).toBe("");
		expect(
			updateRunSummary({
				runsActive: true,
				runs: [{ workspace: "acornd", runs: 1 }],
			}),
		).toBe("1 run across acornd");
		expect(updateRunSummary({ runsActive: true, runs: [] })).toBe("Runs are active");
	});

	it("derives effective, install and workspace scope values with origins", () => {
		const state: DefaultsState = {
			workspaceDefaults: {
				model: { provider: "openai", modelId: "gpt-5.2" },
				thinking: "high",
			},
			installDefaults: {
				model: { provider: "anthropic", modelId: "sonnet-4.5" },
				thinking: "medium",
				agent: "general",
			},
			defaultModel: { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "high" },
			defaultThinking: "high",
			defaultAgent: "general",
			origins: { model: "workspace", thinking: "workspace", agent: "install" },
			defaults: [],
			agents: [],
			skills: [],
			admin: true,
			canMakeRoom: true,
		};
		expect(deriveScopeChain(state)).toEqual({
			effective: {
				model: "openai / gpt-5.2",
				thinking: "high",
				agent: "general",
				origins: {
					model: "workspace",
					thinking: "workspace",
					agent: "install",
				},
			},
			install: {
				model: "anthropic / sonnet-4.5",
				thinking: "medium",
				agent: "general",
			},
			workspace: {
				model: "openai / gpt-5.2",
				thinking: "high",
				agent: "inherit",
			},
		});
		const empty = deriveScopeChain({
			...state,
			workspaceDefaults: {},
			defaultModel: undefined,
			defaultThinking: "",
			defaultAgent: "",
			origins: {},
			installDefaults: {},
		});
		expect(empty.effective).toEqual({
			model: "none",
			thinking: "none",
			agent: "none",
			origins: { model: "none", thinking: "none", agent: "none" },
		});
		expect(empty.install).toEqual({
			model: "none",
			thinking: "none",
			agent: "none",
		});
		expect(empty.workspace).toEqual({
			model: "inherit",
			thinking: "inherit",
			agent: "inherit",
		});
	});

	it("formats trace contributions and parses list inputs", () => {
		expect(
			formatTraceContributes({
				model: "anthropic/sonnet-4.5",
				thinking: "medium",
				agent: "general",
			}),
		).toBe("model anthropic/sonnet-4.5 · thinking medium · agent general");
		expect(formatTraceContributes(undefined)).toBe("");
		expect(formatTraceContributes(["a", "b"])).toBe("a, b");
		expect(parseHostsInput("api.github.com, registry.npmjs.org, ")).toEqual([
			"api.github.com",
			"registry.npmjs.org",
		]);
	});

	it("counts effective secrets and normalises write scopes", () => {
		const answer: SecretsAnswer = {
			global: [],
			own: [],
			effective: [
				{
					name: "A",
					description: "",
					scope: "global",
					allowEnv: true,
					rotatedAt: "",
				},
				{
					name: "B",
					description: "",
					scope: "workspace",
					allowEnv: true,
					rotatedAt: "",
				},
			],
		};
		expect(secretCount(answer)).toBe(2);
		expect(secretCount({ global: answer.effective, own: [], effective: [] })).toBe(2);
		expect(
			secretScope({
				name: "A",
				description: "",
				scope: "install",
				allowEnv: true,
				rotatedAt: "",
			}),
		).toBe("global");
		expect(
			secretScope({
				name: "B",
				description: "",
				scope: "",
				source: "global",
				allowEnv: true,
				rotatedAt: "",
			}),
		).toBe("global");
	});
});

describe("people and secret form helpers", () => {
	it("describes what a person may run and when they were last here", () => {
		const admin: Person = {
			email: "owner@example.com",
			role: "admin",
			state: "active",
			models: [],
			created: "2026-11-01",
			last_seen: "2026-12-17",
		};
		expect(personMayRun(admin)).toBe("runs every model: the install is theirs");
		expect(personMayRun({ ...admin, role: "member" })).toBe("may run every model");
		expect(personMayRun({ ...admin, role: "member", models: ["a/one"] })).toBe(
			"may run 1 model: a/one",
		);
		expect(personMayRun({ ...admin, role: "member", models: ["a/one", "b/two"] })).toBe(
			"may run 2 models",
		);
		expect(personSeenLine(admin)).toBe("last seen 2026-12-17");
		expect(personSeenLine({ ...admin, last_seen: "", state: "invited" })).toBe(
			"has not signed in yet",
		);
		expect(personSeenLine({ ...admin, last_seen: "", state: "active" })).toBe("");
		expect(personSummaryLine(admin)).toBe(
			"runs every model: the install is theirs · last seen 2026-12-17 · created 2026-11-01",
		);
	});

	it("uppercases and validates secret names, hosts and substitution locations", () => {
		expect(validSecretName("GITHUB_TOKEN")).toBe(true);
		expect(validSecretName("github_token")).toBe(false);
		expect(validSecretName("_TOKEN")).toBe(false);
		expect(validSecretName("")).toBe(false);
		expect(normaliseSecretNameInput("sentry-dsn 2")).toBe("SENTRYDSN2");
		expect(normaliseSecretNameInput("a".repeat(140))).toHaveLength(128);
		expect(splitSecretHosts(" API.GitHub.com, *.example.org , ")).toEqual([
			"api.github.com",
			"*.example.org",
		]);
		expect(secretLocations({ headers: true, query: false, body: true })).toEqual([
			"headers",
			"body",
		]);
		expect(secretLocations({})).toEqual([]);
		expect(secretLocations(undefined)).toEqual([]);
	});

	it("labels delivery and locations from the engine capability", () => {
		expect(secretDeliveryTag(true)).toBe("substitute");
		expect(secretDeliveryTag(false)).toBe("env");
		const secret = {
			substitution: { headers: true, query: false, body: true },
		};
		expect(secretLocationsLabel(secret, true)).toBe("headers, body");
		expect(secretLocationsLabel(secret, false)).toBe("env");
		expect(
			secretLocationsLabel(
				{ substitution: { headers: false, query: false, body: false } },
				true,
			),
		).toBe("—");
		expect(secretLocationsLabel({ substitution: undefined }, true)).toBe("—");
	});
});
