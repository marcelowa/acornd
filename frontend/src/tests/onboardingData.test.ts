import { describe, expect, it } from "vitest";
import {
	allowlistUpdates,
	allowedChoicesFromSelection,
	completeHostname,
	defaultModelKey,
	desktopHandoffRequestFromFragment,
	linkTokenFromLocation,
	parseDesktopHandoffDecision,
	parseDesktopHandoffInfo,
	parseDesktopHandoffStart,
	nextStep,
	parseAccountPasskeysAnswer,
	parseDoorReport,
	parseRemoteEnable,
	parseRemotePreview,
	parseRemoteStatus,
	parseSessionDevicesAnswer,
	parseSessionInfo,
	preferredDefaultKey,
	skipStep,
	tunnelLine,
} from "../onboardingData";

describe("onboarding flow helpers", () => {
	it("reads a fragment token before the old query code and decodes it", () => {
		expect(linkTokenFromLocation("?code=OLD", "#ABCD-EFGH")).toBe("ABCD-EFGH");
		expect(linkTokenFromLocation("?code=OLD-CODE", "")).toBe("OLD-CODE");
		expect(linkTokenFromLocation("", "#ABCD%2DEFGH")).toBe("ABCD-EFGH");
		expect(linkTokenFromLocation("", "#%E0%A4%A")).toBe("%E0%A4%A");
		expect(linkTokenFromLocation("?other=1", "  ")).toBe("");
	});

	it("reads desktop handoff request ids from the fragment and parses handoff answers", () => {
		expect(desktopHandoffRequestFromFragment("#request-123")).toBe("request-123");
		expect(desktopHandoffRequestFromFragment("#request=request-456")).toBe("request-456");
		expect(desktopHandoffRequestFromFragment("#request%2D789")).toBe("request-789");
		expect(desktopHandoffRequestFromFragment("#%E0%A4%A")).toBe("%E0%A4%A");
		expect(desktopHandoffRequestFromFragment("#")).toBeNull();
		expect(desktopHandoffRequestFromFragment("#request=")).toBeNull();
		expect(
			parseDesktopHandoffStart({
				id: "request-1",
				url: "https://lab.example.ts.net/desktop/connect#request-1",
				expiresAt: "2026-12-23T12:05:00Z",
			}),
		).toEqual({
			id: "request-1",
			url: "https://lab.example.ts.net/desktop/connect#request-1",
			expiresAt: "2026-12-23T12:05:00Z",
		});
		expect(
			parseDesktopHandoffStart({
				id: "request-1",
				url: "http://127.0.0.1:7777/desktop/connect#request-1",
				expires_at: "2026-12-23T12:05:00Z",
			}).expiresAt,
		).toBe("2026-12-23T12:05:00Z");
		for (const bad of [
			null,
			{ id: "", url: "https://lab/desktop/connect#x", expiresAt: "x" },
			{ id: "x", url: "ftp://lab/desktop/connect#x", expiresAt: "x" },
			{ id: "x", url: "https://lab/other#x", expiresAt: "x" },
			{ id: "x", url: "https://lab/desktop/connect#x", expiresAt: "" },
		]) {
			expect(() => parseDesktopHandoffStart(bad)).toThrow("invalid desktop sign-in response");
		}
		expect(
			parseDesktopHandoffInfo({
				label: "Studio Mac",
				status: "pending",
				expires_at: "2026-12-23T12:05:00Z",
			}),
		).toEqual({
			label: "Studio Mac",
			status: "pending",
			expiresAt: "2026-12-23T12:05:00Z",
		});
		for (const bad of [
			null,
			{ label: "", status: "pending", expiresAt: "x" },
			{ label: "Studio", status: "strange", expiresAt: "x" },
			{ label: "Studio", status: "pending", expiresAt: "" },
		]) {
			expect(() => parseDesktopHandoffInfo(bad)).toThrow("invalid desktop sign-in response");
		}
		expect(parseDesktopHandoffDecision({ status: "approved" })).toEqual({
			status: "approved",
		});
		expect(parseDesktopHandoffDecision({ status: "cancelled" })).toEqual({
			status: "cancelled",
		});
		for (const bad of [null, { status: "pending" }, { status: "extra" }]) {
			expect(() => parseDesktopHandoffDecision(bad)).toThrow(
				"invalid desktop sign-in response",
			);
		}
	});

	it("completes a hostname label with the zone and keeps a whole name", () => {
		expect(completeHostname("console", "acornd.app")).toBe("console.acornd.app");
		expect(completeHostname(" console.acornd.app ", "acornd.app")).toBe("console.acornd.app");
		expect(completeHostname("https://Console.Acornd.App/", "acornd.app")).toBe(
			"console.acornd.app",
		);
		expect(completeHostname("", "acornd.app")).toBe("");
		expect(completeHostname("console", "")).toBe("console");
	});

	it("moves through optional steps and skips to finish", () => {
		expect(nextStep("remote")).toBe("provider");
		expect(nextStep("provider")).toBe("models");
		expect(skipStep("remote")).toBe("provider");
		expect(skipStep("provider")).toBe("models");
		expect(skipStep("models")).toBe("finish");
		expect(skipStep("connect")).toBe("connect");
		expect(skipStep("claim")).toBe("claim");
	});

	it("parses the bridge session, remote and door shapes", () => {
		expect(parseSessionInfo(null)).toEqual({
			setup: false,
			email: "",
			signedIn: false,
			verified: false,
		});
		expect(
			parseSessionInfo({
				setup: true,
				owner: "ignored@example.com",
				email: "owner@example.com",
				signedIn: true,
				verified: true,
			}),
		).toEqual({
			setup: true,
			email: "owner@example.com",
			signedIn: true,
			verified: true,
		});
		expect(
			parseRemoteStatus({
				configured: true,
				tokenStored: true,
				hostname: "console.acornd.app",
				restartRequired: true,
				steps: [
					{ name: "tunnel", created: true },
					{ created: true },
					{ name: "dns", created: false, moved: true, detail: "kept" },
				],
			}),
		).toEqual({
			configured: true,
			hostname: "console.acornd.app",
			zoneId: undefined,
			accountId: undefined,
			updated: undefined,
			tunnelId: undefined,
			tunnel: undefined,
			tunnelDetail: undefined,
			restartRequired: true,
			steps: [
				{ name: "tunnel", created: true },
				{ name: "dns", created: false, moved: true, detail: "kept" },
			],
		});
		expect(
			parseRemotePreview({
				zones: [
					{ name: "acornd.app", id: "z1", accountId: "a1" },
					{ name: "", id: "z2" },
				],
				teamDomain: "old.cloudflareaccess.com",
			}),
		).toEqual({
			zones: [{ name: "acornd.app", id: "z1", accountId: "a1" }],
		});
		expect(parseRemoteEnable({ restarting: true })).toEqual({ restarting: true });
		expect(parseRemoteEnable(null)).toEqual({ restarting: false });
		expect(
			parseDoorReport({
				ok: true,
				status: 200,
				guarded: true,
				keys: true,
				login: "https://old.cloudflareaccess.com",
				detail: "the hostname answers as this acornd",
			}),
		).toEqual({
			ok: true,
			status: 200,
			detail: "the hostname answers as this acornd",
		});
		expect(parseDoorReport({ ok: false, status: 302, detail: "redirected" })).toEqual({
			ok: false,
			status: 302,
			detail: "redirected",
		});
		expect(
			parseSessionDevicesAnswer({
				devices: [
					{
						id: "dev-1",
						client: "desktop",
						label: "Studio",
						created: "2026-12-01T10:00:00Z",
						last_seen: "2026-12-23T12:00:00Z",
						expires_at: "2027-06-21T12:00:00Z",
						current: true,
					},
					{ id: "", client: "web" },
				],
				sessions: [{ id: "legacy" }],
			}),
		).toEqual({
			devices: [
				{
					id: "dev-1",
					client: "desktop",
					label: "Studio",
					created: "2026-12-01T10:00:00Z",
					last_seen: "2026-12-23T12:00:00Z",
					expires_at: "2027-06-21T12:00:00Z",
					current: true,
				},
			],
		});
		expect(
			parseAccountPasskeysAnswer({
				passkeys: [
					{
						id: "pk-1",
						name: "Laptop",
						created: "2026-12-01T10:00:00Z",
						rp_id: "console.example.com",
						public_key: "secret",
					},
					{ id: "", name: "ignored" },
					{ id: "pk-2", name: "  ", created: "", rp_id: "" },
				],
			}),
		).toEqual({
			passkeys: [
				{
					id: "pk-1",
					name: "Laptop",
					created: "2026-12-01T10:00:00Z",
					rp_id: "console.example.com",
				},
				{ id: "pk-2", created: "", rp_id: "" },
			],
		});
	});
});

describe("onboarding model allowlist helpers", () => {
	const providers = [
		{
			id: "anthropic",
			models: [{ id: "sonnet-4.5" }, { id: "haiku-4.5" }, { id: "opus-4.5" }],
		},
		{ id: "openai", models: [{ id: "gpt-5.2" }] },
	];

	it("derives allowed choices and preselects the install default when allowed", () => {
		const selected = {
			anthropic: ["sonnet-4.5", "haiku-4.5"],
			openai: ["gpt-5.2"],
		};
		const choices = allowedChoicesFromSelection(providers, selected);
		expect(choices.map((choice) => choice.key)).toEqual([
			"anthropic/sonnet-4.5",
			"anthropic/haiku-4.5",
			"openai/gpt-5.2",
		]);
		expect(defaultModelKey(choices, "anthropic/haiku-4.5")).toBe("anthropic/haiku-4.5");
		expect(defaultModelKey(choices, "openai/missing")).toBe("anthropic/sonnet-4.5");
		expect(defaultModelKey([], "anthropic/sonnet-4.5")).toBe("");
		expect(
			preferredDefaultKey({
				installDefaultsModel: { provider: "anthropic", modelId: "sonnet-4.5" },
				defaultModel: { provider: "openai", modelId: "gpt-5.2" },
			}),
		).toBe("anthropic/sonnet-4.5");
		expect(
			preferredDefaultKey({ defaultModel: { provider: "openai", modelId: "gpt-5.2" } }),
		).toBe("openai/gpt-5.2");
		expect(preferredDefaultKey({})).toBe("");
	});

	it("writes only changed providers and clears an emptied provider", () => {
		const initial = { anthropic: ["sonnet-4.5"], openai: ["gpt-5.2"] };
		const selected = {
			anthropic: ["sonnet-4.5", "haiku-4.5"],
			openai: [],
		};
		expect(allowlistUpdates(providers, initial, selected)).toEqual([
			{ provider: "anthropic", models: ["sonnet-4.5", "haiku-4.5"] },
			{ provider: "openai", models: [] },
		]);
		expect(allowlistUpdates(providers, initial, initial)).toEqual([]);
		expect(allowlistUpdates(providers, {}, { anthropic: ["opus-4.5"] })).toEqual([
			{ provider: "anthropic", models: ["opus-4.5"] },
		]);
	});
});

describe("the connector line", () => {
	it("turns each connector state into one sentence and keeps its detail", () => {
		expect(tunnelLine("connected", undefined)).toBe("the tunnel is connected");
		expect(tunnelLine("connecting", undefined)).toBe("the tunnel is connecting…");
		expect(tunnelLine("starting", undefined)).toBe("the tunnel is connecting…");
		expect(tunnelLine("restarting", undefined)).toBe("the tunnel is restarting");
		expect(tunnelLine("stopped", undefined)).toBe("the tunnel is stopped");
		expect(tunnelLine("not started", "no token")).toBe("the tunnel is not running: no token");
		expect(tunnelLine("not started", "")).toBe("the tunnel is not running");
		expect(tunnelLine(undefined, "detail")).toBe("");
		expect(tunnelLine("unknown", undefined)).toBe("");
	});
});
