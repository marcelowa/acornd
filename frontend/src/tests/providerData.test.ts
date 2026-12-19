import { describe, expect, it } from "vitest";
import type { ProviderAuthEvent, ProviderInfo } from "../bridge";
import {
	allowlistCounts,
	allowedModelChoices,
	authFlowAnswerFailed,
	authFlowAnswered,
	authFlowStarted,
	countAllowedModels,
	foldAuthEvent,
	formatContextWindow,
	normalizeProviderAuthPayload,
	parseInstallSettingsState,
	parseProviderAllowlist,
	parseProviderCatalog,
	parseProviderAuthEvent,
	providerStatusText,
	rememberAuthEvent,
	takeAuthEvents,
	type AuthWaiting,
} from "../providerData";

const provider: ProviderInfo = {
	id: "anthropic",
	name: "Anthropic",
	authenticated: false,
	authTypes: ["api_key", "oauth"],
	models: [
		{
			id: "sonnet-4.5",
			name: "sonnet-4.5",
			contextWindow: 200000,
			thinkingLevels: ["off", "low", "medium", "high"],
		},
		{
			id: "haiku-4.5",
			name: "haiku-4.5",
			contextWindow: 200000,
			thinkingLevels: ["off", "low", "medium"],
		},
	],
};

describe("provider parsers and helpers", () => {
	it("parses catalogs tolerantly and keeps unfiltered models", () => {
		const providers = parseProviderCatalog({
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					authenticated: false,
					authTypes: ["api_key", "oauth", "api_key", "bad"],
					models: [
						{
							id: "sonnet-4.5",
							name: "sonnet-4.5",
							contextWindow: 200000,
							thinkingLevels: ["off", "low", "medium", "high"],
						},
						{ id: "plain" },
						{ name: "missing id" },
					],
				},
				{ id: "anthropic", name: "duplicate" },
				{
					id: "openai",
					name: "OpenAI",
					authenticated: true,
					authType: "api_key",
					models: [],
				},
				{ name: "wicked" },
			],
		});
		expect(providers.map((item) => item.id)).toEqual(["anthropic", "openai"]);
		expect(providers[0]?.authTypes).toEqual(["api_key", "oauth"]);
		expect(providers[0]?.models).toHaveLength(2);
		expect(providers[0]?.models[1]).toMatchObject({ id: "plain", name: "plain" });
		expect(providers[1]).toMatchObject({ authenticated: true, authType: "api_key" });
		expect(parseProviderCatalog(null)).toEqual([]);
	});

	it("parses allowlists where absent or empty means no allowed models", () => {
		expect(parseProviderAllowlist(null)).toEqual({});
		expect(
			parseProviderAllowlist({
				providers: { anthropic: ["sonnet-4.5", 7], openai: [], google: "bad" },
			}),
		).toEqual({ anthropic: ["sonnet-4.5"] });
		const choices = allowedModelChoices([provider], { anthropic: ["haiku-4.5", "missing"] });
		expect(choices.map((choice) => choice.model.id)).toEqual(["haiku-4.5"]);
		expect(allowlistCounts([provider], {})).toEqual({ models: 0, providers: 0 });
		expect(allowlistCounts([provider], { anthropic: ["sonnet-4.5"] })).toEqual({
			models: 1,
			providers: 1,
		});
		expect(countAllowedModels(provider, { anthropic: ["sonnet-4.5", "haiku-4.5"] })).toBe(2);
	});

	it("formats context windows and provider status", () => {
		expect(formatContextWindow(200000)).toBe("200k");
		expect(formatContextWindow(128000)).toBe("128k");
		expect(formatContextWindow(1000000)).toBe("1m");
		expect(formatContextWindow(1500000)).toBe("1.5m");
		expect(formatContextWindow(undefined)).toBe("—");
		expect(providerStatusText(provider)).toBe("not connected");
		expect(providerStatusText({ ...provider, authenticated: true, authType: "oauth" })).toBe(
			"signed in · oauth",
		);
		expect(providerStatusText({ ...provider, authenticated: true, authType: "api_key" })).toBe(
			"key on file · api_key",
		);
	});

	it("parses install settings state with defaults and agents", () => {
		const state = parseInstallSettingsState({
			installDefaults: {
				model: { provider: "anthropic", modelId: "sonnet-4.5" },
				thinking: "medium",
				agent: "general",
			},
			workspaceDefaults: { thinking: "low" },
			defaultModel: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "medium" },
			defaultThinking: "medium",
			defaultAgent: "general",
			agents: [
				{ name: "general", layer: "built-in" },
				{ name: "reviewer", source: "agents/reviewer.md" },
				{},
			],
		});
		expect(state.installDefaults.model).toEqual({
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: undefined,
		});
		expect(state.installDefaults.thinking).toBe("medium");
		expect(state.workspaceDefaults.thinking).toBe("low");
		expect(state.defaultModel?.modelId).toBe("sonnet-4.5");
		expect(state.agents.map((agent) => agent.name)).toEqual(["general", "reviewer"]);
		expect(parseInstallSettingsState(null)).toMatchObject({
			installDefaults: { model: undefined, thinking: undefined, agent: undefined },
			agents: [],
			defaultThinking: "",
		});
	});
});

describe("provider auth flow", () => {
	it("folds prompts, notices, progress, cancellation and outcomes", () => {
		let flow = authFlowStarted("auth-1", provider, "oauth", []);
		flow = foldAuthEvent(flow, { kind: "auth_url", url: "https://login.example" });
		flow = foldAuthEvent(flow, {
			kind: "device_code",
			userCode: "ABCD",
			verificationUri: "https://device.example",
		});
		flow = foldAuthEvent(flow, { kind: "progress", message: "Waiting" });
		expect(flow.progress).toBe("Waiting");
		expect(flow.notices.map((notice) => notice.kind)).toEqual(["auth_url", "device_code"]);
		flow = foldAuthEvent(flow, {
			kind: "prompt",
			promptId: "p1",
			promptType: "secret",
			message: "Key",
		});
		expect(flow.prompt?.promptId).toBe("p1");
		flow = foldAuthEvent(flow, { kind: "prompt_cancelled", promptId: "other" });
		expect(flow.prompt?.promptId).toBe("p1");
		flow = foldAuthEvent(flow, { kind: "prompt_cancelled", promptId: "p1" });
		expect(flow.prompt).toBeUndefined();
		expect(flow.answered).toBe(true);

		const answered = authFlowAnswered(
			{
				...flow,
				prompt: { kind: "prompt", promptId: "p2", promptType: "text", message: "m" },
				answering: true,
			},
			"p2",
		);
		expect(answered.prompt).toBeUndefined();
		expect(answered.answering).toBe(false);
		const failed = authFlowAnswerFailed(
			{
				...answered,
				prompt: { kind: "prompt", promptId: "p3", promptType: "text", message: "m" },
				answering: true,
			},
			"p3",
		);
		expect(failed.answering).toBe(false);

		expect(foldAuthEvent(flow, { kind: "done", providerId: "anthropic" }).outcome).toEqual({
			ok: true,
		});
		expect(foldAuthEvent(flow, { kind: "error", message: "denied" }).outcome).toEqual({
			ok: false,
			message: "denied",
		});
		expect(foldAuthEvent(flow, { kind: "info", message: "note" }).notices.at(-1)).toEqual({
			kind: "info",
			message: "note",
		});
	});

	it("buffers early frames by auth id and folds them when the flow starts", () => {
		const waiting: AuthWaiting = new Map();
		const prompt: ProviderAuthEvent = {
			kind: "prompt",
			promptId: "p1",
			promptType: "text",
			message: "Key",
		};
		rememberAuthEvent(waiting, "auth-1", prompt);
		const cached = takeAuthEvents(waiting, "auth-1");
		expect(cached).toHaveLength(1);
		expect(takeAuthEvents(waiting, "auth-1")).toEqual([]);
		const flow = authFlowStarted("auth-1", provider, "api_key", cached);
		expect(flow.prompt?.promptId).toBe("p1");
	});

	it("normalizes auth payloads and events", () => {
		expect(
			normalizeProviderAuthPayload({
				kind: "auth",
				workspace: "personal",
				authId: "auth-1",
				event: { kind: "device_code", userCode: "ABCD", verificationUri: "https://v" },
			}),
		).toEqual({
			kind: "auth",
			workspace: "personal",
			authId: "auth-1",
			event: {
				kind: "device_code",
				userCode: "ABCD",
				verificationUri: "https://v",
				intervalSeconds: undefined,
				expiresInSeconds: undefined,
			},
		});
		expect(
			normalizeProviderAuthPayload({
				kind: "error",
				workspace: "personal",
				message: "stream died",
			}),
		).toEqual({ kind: "error", workspace: "personal", message: "stream died" });
		expect(
			normalizeProviderAuthPayload({
				kind: "auth",
				workspace: "personal",
				authId: "",
				event: {},
			}),
		).toBeNull();
		expect(
			parseProviderAuthEvent({
				kind: "prompt",
				promptId: "p",
				message: "m",
				promptType: "bad",
			}),
		).toBeNull();
		expect(
			parseProviderAuthEvent({
				kind: "info",
				message: "hello",
				links: [{ url: "https://x" }],
			}),
		).toEqual({
			kind: "info",
			message: "hello",
			links: [{ url: "https://x", label: undefined }],
		});
	});
});
