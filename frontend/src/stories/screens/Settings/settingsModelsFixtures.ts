import type { FakeGatewayOptions } from "../../../storybook/fakeGateway";
import { consoleFixture } from "../../../storybook/fixtures";

interface CatalogModel {
	id: string;
	name: string;
	contextWindow?: number;
	thinkingLevels?: string[];
}

interface CatalogProvider {
	id: string;
	name: string;
	authenticated: boolean;
	authType?: string;
	source?: string;
	authTypes: string[];
	models: CatalogModel[];
}

// Provider catalog shape and values from frontend/tests/journeys/slice3.spec.ts, which is the
// existing fake for the Models & providers pane. The wire state fixture has one provider; this
// catalog adds the not-connected, authenticated and model-less providers the pane has to show.
export function providerCatalog(): { providers: CatalogProvider[] } {
	return {
		providers: [
			{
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
					{
						id: "opus-4.5",
						name: "opus-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
			{
				id: "openai",
				name: "OpenAI",
				authenticated: true,
				authType: "api_key",
				source: "env",
				authTypes: ["api_key"],
				models: [
					{
						id: "gpt-5.2",
						name: "gpt-5.2",
						contextWindow: 400000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
			{
				id: "local",
				name: "Local",
				authenticated: false,
				authTypes: [],
				models: [{ id: "faux-1", name: "faux-1" }],
			},
		],
	};
}

const baseAllowlist: Record<string, string[]> = {
	anthropic: ["sonnet-4.5"],
	openai: ["gpt-5.2"],
};

export function modelsFixture(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	return {
		...consoleFixture(),
		providerCatalog: providerCatalog(),
		providerAllowlist: { ...baseAllowlist },
		...overrides,
	};
}

/** More providers than the base catalog, so the search and the two groups have something to do. */
export function manyProvidersFixture(): FakeGatewayOptions {
	const extra = (
		id: string,
		name: string,
		authenticated: boolean,
		authTypes: string[],
		models: string[],
	): CatalogProvider => ({
		id,
		name,
		authenticated,
		...(authenticated ? { authType: authTypes[0] ?? "api_key" } : {}),
		authTypes,
		models: models.map((model) => ({
			id: model,
			name: model,
			contextWindow: 200000,
			thinkingLevels: ["off", "low", "high"],
		})),
	});
	return modelsFixture({
		providerCatalog: {
			providers: [
				...providerCatalog().providers,
				extra("google", "Google", true, ["oauth"], ["gemini-3-pro", "gemini-3-flash"]),
				extra("openrouter", "OpenRouter", false, ["api_key"], ["qwen3-coder", "glm-4.6"]),
				extra("mistral", "Mistral", false, ["api_key"], ["devstral-2"]),
				extra("xai", "xAI", false, ["api_key", "oauth"], ["grok-4"]),
			],
		},
	});
}
