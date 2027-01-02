import { describe, expect, it } from "vitest";
import type { SecretsAnswer, UpdateStatus } from "../bridge";
import {
	normaliseSecretNameInput,
	parseHostsInput,
	secretCount,
	secretLocations,
	secretLocationsLabel,
	secretScope,
	splitSecretHosts,
	updateRunSummary,
	validSecretName,
} from "../settings/settingsData";

describe("settings slice 8 helpers", () => {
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

	it("parses list inputs", () => {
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
					rotatedAt: "",
				},
				{
					name: "B",
					description: "",
					scope: "workspace",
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
				rotatedAt: "",
			}),
		).toBe("global");
		expect(
			secretScope({
				name: "B",
				description: "",
				scope: "",
				source: "global",
				rotatedAt: "",
			}),
		).toBe("global");
	});
});

describe("people and secret form helpers", () => {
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

	it("lists the locations a value is substituted in", () => {
		expect(
			secretLocationsLabel({ substitution: { headers: true, query: false, body: true } }),
		).toBe("headers, body");
		expect(secretLocationsLabel({ substitution: undefined })).toBe("—");
	});
});
