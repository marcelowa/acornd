import { describe, expect, it } from "vitest";
import type { ProviderInfo } from "../bridge";
import { composerBlockedFor, composerChipsFor, parseFrameData } from "../gatewayData";
import { toTranscript, type WireView } from "../wire";

function baseView(): WireView {
	return {
		entries: [
			{
				id: 1,
				kind: "acornd.message",
				model: [{ content: "Question" }],
			},
			{
				id: 4,
				kind: "pi.assistant",
				model: [
					{
						content: [
							{ type: "text", text: "Running a tool" },
							{
								type: "toolCall",
								id: "call-1",
								name: "rg",
								arguments: { command: "-n foo gateway" },
							},
						],
					},
				],
			},
			{
				id: 5,
				kind: "pi.tool-result",
				model: [
					{
						content: [{ type: "text", text: "match" }],
						toolCallId: "call-1",
						toolName: "rg",
					},
				],
			},
		],
		docs: {
			"pi.live": {
				tools: [
					{
						callId: "call-1",
						name: "rg",
						output: "duplicate result",
						status: "running",
					},
					{
						callId: "call-2",
						name: "go test",
						output: "=== RUN TestX",
						status: "running",
					},
				],
				generation: {
					message: {
						content: [
							{ type: "thinking", thinking: "checking output" },
							{ type: "text", text: "Partial reply" },
						],
					},
				},
			},
		},
	};
}

describe("live transcript mapping", () => {
	it("skips settled live tools and renders streaming generation blocks", () => {
		const entries = toTranscript(baseView(), { running: true });
		const liveTool = entries.find(
			(entry) => entry.kind === "tool" && entry.id === "live-call-2",
		);
		expect(liveTool).toBeDefined();
		if (liveTool?.kind !== "tool") return;
		expect(liveTool.block).toMatchObject({
			name: "go test",
			args: "",
			status: "running",
			output: "=== RUN TestX",
		});
		expect(entries.some((entry) => entry.kind === "tool" && entry.id === "live-call-1")).toBe(
			false,
		);
		const live = entries.find((entry) => entry.kind === "assistant" && entry.id === "live");
		expect(live).toBeDefined();
		if (live?.kind !== "assistant") return;
		expect(live.live).toBe(true);
		expect(live.blocks.map((block) => block.kind)).toEqual(["thinking", "text"]);
		expect(live.blocks[0]).toMatchObject({ text: "checking output", live: true });
		expect(live.blocks[1]).toMatchObject({ text: "Partial reply", live: true });
	});

	it("settles live tools when the run is no longer running", () => {
		const entries = toTranscript(baseView(), { running: false });
		const tool = entries.find((entry) => entry.kind === "tool" && entry.id === "live-call-2");
		if (tool?.kind !== "tool") throw new Error("missing live tool");
		expect(tool.block.status).toBe("done");
		const live = entries.find((entry) => entry.kind === "assistant" && entry.id === "live");
		if (live?.kind !== "assistant") throw new Error("missing live generation");
		expect(live.live).toBeUndefined();
		expect(live.blocks[0]).not.toHaveProperty("live");
	});

	it("maps error generations, diagnostics and skips empty streaming", () => {
		const failed = toTranscript(
			{
				entries: [],
				docs: {
					"pi.live": {
						tools: [
							{
								callId: "call-err",
								name: "bash",
								status: "running",
								diagnostics: [{ severity: "error" }],
							},
						],
						generation: {
							message: {
								content: [{ type: "thinking", thinking: "  " }],
								stopReason: "error",
								errorMessage: "provider exploded",
								provider: "anthropic",
								model: "sonnet",
							},
						},
					},
				},
			},
			{ running: true },
		);
		const tool = failed.find((entry) => entry.kind === "tool");
		if (tool?.kind !== "tool") throw new Error("missing failed tool");
		expect(tool.block.status).toBe("failed");
		const assistant = failed.find((entry) => entry.kind === "assistant");
		if (assistant?.kind !== "assistant") throw new Error("missing error assistant");
		expect(assistant.blocks).toEqual([]);
		expect(assistant.error).toBe("anthropic/sonnet: provider exploded");

		const empty = toTranscript(
			{
				docs: {
					"pi.live": {
						generation: {
							message: {
								content: [
									{ type: "thinking", thinking: "   " },
									{ type: "text", text: " " },
								],
							},
						},
					},
				},
			},
			{ running: true },
		);
		expect(empty).toEqual([]);
	});

	it("parses live docs generation and tool diagnostics from frame data", () => {
		const frame = parseFrameData({
			type: "view",
			conversationId: "7",
			value: {
				entries: [],
				docs: {
					"pi.live": {
						tools: [
							{
								callId: "c1",
								name: "rg",
								output: "match",
								status: "running",
								diagnostics: [{ severity: "error" }],
							},
						],
						generation: {
							message: {
								content: [
									{ type: "thinking", thinking: "thinking" },
									{ type: "text", text: "partial" },
								],
								stopReason: "error",
								errorMessage: "failed",
							},
						},
					},
				},
			},
		});
		expect(frame.docs?.["pi.live"]?.tools?.[0]).toMatchObject({
			callId: "c1",
			name: "rg",
			status: "running",
			output: "match",
			diagnostics: [{ severity: "error" }],
		});
		expect(frame.docs?.["pi.live"]?.generation?.message).toMatchObject({
			stopReason: "error",
			errorMessage: "failed",
		});
	});
});

describe("composer state helpers", () => {
	const provider = (authenticated: boolean, models = 1): ProviderInfo => ({
		id: authenticated ? "a" : "b",
		name: "Provider",
		authenticated,
		authTypes: [],
		models: Array.from({ length: models }, (_, index) => ({
			id: `m${index}`,
			name: `m${index}`,
		})),
	});

	it("computes blocked reasons from state providers", () => {
		expect(composerBlockedFor([])).toBe("no-provider");
		expect(composerBlockedFor([provider(false)])).toBe("no-provider");
		expect(composerBlockedFor([provider(true, 0)])).toBe("no-model");
		expect(composerBlockedFor([provider(true, 1)])).toBeNull();
	});

	it("computes chips from effective binding with defaults and general fallback", () => {
		expect(
			composerChipsFor({
				agent: {
					provider: "anthropic",
					modelId: "sonnet-4.5",
					thinkingLevel: "high",
					definition: "reviewer",
				},
				defaultModel: {
					provider: "anthropic",
					modelId: "sonnet-4.5",
					thinkingLevel: undefined,
					definition: undefined,
				},
				defaultThinking: "medium",
				defaultAgent: "general",
			}),
		).toEqual({ agent: "reviewer", model: "sonnet-4.5", thinking: "high" });
		expect(
			composerChipsFor({
				agent: undefined,
				defaultModel: {
					provider: "openai",
					modelId: "gpt-5.2",
					thinkingLevel: undefined,
					definition: undefined,
				},
				defaultThinking: "low",
				defaultAgent: "",
			}),
		).toEqual({ agent: "general", model: "gpt-5.2", thinking: "low" });
	});
});
