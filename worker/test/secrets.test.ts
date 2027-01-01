import { describe, expect, test } from "bun:test";
import { parseSecrets, secretSection } from "../src/secrets.ts";
import { answerText, formatList } from "../src/secret-tool.ts";

describe("the secrets control sends", () => {
	test("a JSON array of names, descriptions, hosts, delivery, locations, placeholder and format", () => {
		const secrets = parseSecrets(
			JSON.stringify([
				{
					name: "GITHUB_TOKEN",
					description: "read-only token",
					hosts: ["api.github.com"],
					delivery: "substitute",
					substitution: { headers: true, query: false, body: true },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
				{ name: "DB_PASSWORD", description: "", hosts: [], delivery: "environment" },
			]),
		);
		expect(secrets).toEqual([
			{
				name: "GITHUB_TOKEN",
				description: "read-only token",
				hosts: ["api.github.com"],
				delivery: "substitute",
				placeholder: "123456789",
				substitution: { headers: true, query: false, body: true },
				format: "9-digit ID number",
			},
			{
				name: "DB_PASSWORD",
				description: "",
				hosts: [],
				delivery: "environment",
				placeholder: "",
			},
		]);
	});

	test("nothing, rather than a crash, when the answer is malformed", () => {
		expect(parseSecrets(undefined)).toEqual([]);
		expect(parseSecrets("")).toEqual([]);
		expect(parseSecrets("not json")).toEqual([]);
		expect(parseSecrets(`{"name":"TOKEN"}`)).toEqual([]);
		expect(parseSecrets(`[{"description":"no name"}]`)).toEqual([]);
	});

	test("only the fields it understands, with safe delivery and substitution defaults", () => {
		const secrets = parseSecrets(
			JSON.stringify([{ name: "TOKEN", hosts: ["api.example.com", 3], delivery: "other" }]),
		);
		expect(secrets).toEqual([
			{
				name: "TOKEN",
				description: "",
				hosts: ["api.example.com"],
				delivery: "substitute",
				placeholder: "$ACORND_TOKEN",
				substitution: { headers: true, query: false, body: false },
			},
		]);
	});

	test("partial substitution defaults headers on and a missing placeholder to $ACORND_<NAME>", () => {
		const secrets = parseSecrets(
			JSON.stringify([
				{ name: "FORM_ID", delivery: "substitute", substitution: { body: true } },
				{ name: "EMPTY", delivery: "substitute", placeholder: "", substitution: null },
				{
					name: "ENV_ONLY",
					delivery: "environment",
					placeholder: "ignored",
					substitution: { headers: true, query: true, body: true },
					format: "not shown",
				},
			]),
		);
		expect(secrets).toEqual([
			{
				name: "FORM_ID",
				description: "",
				hosts: [],
				delivery: "substitute",
				placeholder: "$ACORND_FORM_ID",
				substitution: { headers: true, query: false, body: true },
			},
			{
				name: "EMPTY",
				description: "",
				hosts: [],
				delivery: "substitute",
				placeholder: "$ACORND_EMPTY",
				substitution: { headers: true, query: false, body: false },
			},
			{
				name: "ENV_ONLY",
				description: "",
				hosts: [],
				delivery: "environment",
				placeholder: "",
				format: "not shown",
			},
		]);
	});
});

describe("the prompt section", () => {
	test("is absent when there are no secrets", () => {
		expect(secretSection([])).toBeUndefined();
	});

	test("names each secret and what a name is not", () => {
		const section = secretSection([
			{
				name: "GITHUB_TOKEN",
				description: "read-only token",
				hosts: ["api.github.com", "github.com"],
				delivery: "substitute",
				placeholder: "123456789",
				substitution: { headers: true, query: true, body: false },
				format: "9-digit ID number",
			},
			{
				name: "DB_PASSWORD",
				description: "the project database",
				hosts: [],
				delivery: "environment",
				placeholder: "",
			},
		]);
		expect(section).toContain("never print a secret");
		expect(section).toContain(
			"GITHUB_TOKEN is set to the literal 123456789; use $GITHUB_TOKEN in a shell or send 123456789 directly for api.github.com, github.com over HTTPS.",
		);
		expect(section).toContain("It substitutes in headers, query.");
		expect(section).toContain('Format hint "9-digit ID number".');
		expect(section).toContain("the placeholder text is not itself a variable");
		expect(section).toContain("The placeholder is only a suggestion");
		expect(section).toContain("ask for a different literal with the secret tool");
		expect(section).not.toContain("$ACORND_NAME");
		expect(section).toContain(
			"DB_PASSWORD: the project database The sandbox environment holds the real value.",
		);
	});

	test("uses each substitute secret's own placeholder and locations", () => {
		const section = secretSection([
			{
				name: "FORM_ID",
				description: "customer id",
				hosts: ["forms.example.com"],
				delivery: "substitute",
				placeholder: "123456789",
				substitution: { headers: false, query: true, body: false },
			},
			{
				name: "CARD_NUMBER",
				description: "",
				hosts: ["pay.example.com"],
				delivery: "substitute",
				placeholder: "4111111111111111",
				substitution: { headers: true, query: false, body: true },
			},
		]);
		expect(section).toContain("FORM_ID is set to the literal 123456789");
		expect(section).toContain("CARD_NUMBER is set to the literal 4111111111111111");
		expect(section).toContain("It substitutes in query.");
		expect(section).toContain("It substitutes in headers, body.");
		expect(section).not.toContain("$ACORND_");
	});

	test("an environment-only workspace is never told about substitution", () => {
		const section = secretSection([
			{
				name: "DB_PASSWORD",
				description: "the project database",
				hosts: [],
				delivery: "environment",
				placeholder: "",
				substitution: { headers: true, query: false, body: false },
				format: "a password",
			},
		]);
		expect(section).toContain(
			"DB_PASSWORD: the project database The sandbox environment holds the real value.",
		);
		expect(section).not.toContain("substitut");
		expect(section).not.toContain("placeholder");
		expect(section).not.toContain("headers");
		expect(section).not.toContain("a password");
		expect(section).not.toContain("HTTPS");
	});
});

describe("the list answer", () => {
	test("shows locations, placeholder and format for substitute secrets only", () => {
		const list = formatList({
			secrets: [
				{
					name: "GITHUB_PAT",
					description: "the release token",
					hosts: ["api.github.com"],
					delivery: "substitute",
					status: "delivered",
					substitution: { headers: true, query: true, body: false },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
				{
					name: "DB_PASSWORD",
					description: "the database",
					hosts: [],
					delivery: "environment",
					substitution: { headers: true, query: true, body: true },
					placeholder: "$ACORND_DB_PASSWORD",
					format: "a password",
				},
			],
		});
		expect(list).toContain(
			'- GITHUB_PAT: the release token — delivered (substitute) for api.github.com over HTTPS; substitutes in headers, query; placeholder 123456789; format hint "9-digit ID number"',
		);
		expect(list).not.toContain("the env holds");
		expect(list).toContain("- DB_PASSWORD: the database (environment)");
		expect(list).not.toContain("DB_PASSWORD; substitutes");
		expect(list).not.toContain("$ACORND_DB_PASSWORD");
		expect(list).not.toContain("a password");
	});
});

describe("the request answer text", () => {
	test("a queued acknowledgement names the request and tells the model to stop, nothing else", () => {
		const text = answerText({ cancelled: false, queued: true }, "API_TOKEN");
		expect(text).toBe(
			"Queued API_TOKEN for the user. Stop here; I will continue automatically when it is answered.",
		);
		expect(text).not.toContain("Saved");
		expect(text).not.toContain("restart");
		expect(text).not.toContain("one-time");
	});

	test("a queued one-time acknowledgement says so and carries no placeholder", () => {
		const text = answerText(
			{ cancelled: false, queued: true, oneTime: true, placeholder: "$ACORND_API_TOKEN" },
			"API_TOKEN",
		);
		expect(text).toBe(
			"Queued the one-time request for API_TOKEN for the user. Stop here; I will continue automatically when it is answered.",
		);
		expect(text).not.toContain("$ACORND_API_TOKEN");
		expect(text).not.toContain("Saved");
		expect(text).not.toContain("restart");
	});

	test("reports saved locations, placeholder, format and the running sandbox", () => {
		expect(
			answerText(
				{
					cancelled: false,
					scope: "workspace",
					substitution: { headers: true, query: true, body: false },
					placeholder: "123456789",
					format: "9-digit ID number",
				},
				"TOKEN",
			),
		).toBe(
			"Saved to this workspace (substitutes in headers, query; placeholder 123456789; format 9-digit ID number). The running sandbox has it.",
		);
		expect(
			answerText(
				{
					cancelled: false,
					scope: "global",
					substitution: { headers: false, query: false, body: true },
				},
				"TOKEN",
			),
		).toBe("Saved globally (substitutes in body). The running sandbox has it.");
	});

	test("reports worker and sandbox restarts accurately with no recreate wording", () => {
		for (const [kind, sentence] of [
			["worker", "Stop here; the worker will restart and I will continue automatically."],
			["sandbox", "Stop here; the sandbox will restart and I will continue automatically."],
		] as const) {
			const text = answerText(
				{
					cancelled: false,
					scope: "workspace",
					substitution: { headers: true, query: false, body: false },
					placeholder: "123456789",
					restartRequired: true,
					restartKind: kind,
				},
				"TOKEN",
			);
			expect(text).toContain(sentence);
			expect(text).not.toContain("recreate");
			expect(text).not.toContain("The running sandbox has it.");
		}
	});

	test("omits substitution wording for an environment engine", () => {
		expect(answerText({ cancelled: false, scope: "workspace" }, "TOKEN")).toBe(
			"Saved to this workspace.",
		);
		expect(
			answerText(
				{
					cancelled: false,
					scope: "workspace",
					format: "9-digit ID number",
					placeholder: "$ACORND_ENV",
				},
				"TOKEN",
			),
		).toBe("Saved to this workspace.");
		expect(
			answerText(
				{
					cancelled: false,
					scope: "workspace",
					restartRequired: true,
					restartKind: "worker",
				},
				"TOKEN",
			),
		).toBe(
			"Saved to this workspace. Stop here; the worker will restart and I will continue automatically.",
		);
	});

	test("a cancelled or refused request has no success or restart wording", () => {
		const text = answerText(
			{
				cancelled: true,
				reason: "This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.",
			},
			"TOKEN",
		);
		expect(text).toBe(
			"Not set: This sandbox cannot apply the placeholder change. Nothing was saved; the existing placeholder is unchanged.",
		);
		expect(text).not.toContain("Saved");
		expect(text).not.toContain("restart");
		expect(text).not.toContain("recreate");
	});
});

describe("what the tool says about a removal", () => {
	test("queued, refused, and restart wording", () => {
		expect(answerText({ cancelled: false, queued: true, remove: true }, "TOKEN")).toBe(
			"Queued the request to remove TOKEN for the user. Stop here; I will continue automatically after they answer.",
		);
		expect(
			answerText(
				{ cancelled: true, remove: true, reason: "no secret named TOKEN is set" },
				"TOKEN",
			),
		).toBe("Not removed: no secret named TOKEN is set.");
		expect(
			answerText(
				{ cancelled: false, scope: "workspace", restartKind: "worker-sandbox" },
				"TOKEN",
			),
		).toContain("the worker and sandbox will restart");
	});
});
