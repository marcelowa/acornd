import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "../bridge";
import { createWebBridge } from "../bridgeWeb";

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

function jsonResponse(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function bodyOf(call: FetchCall | undefined): unknown {
	if (call?.init?.body === undefined || typeof call.init.body !== "string") return undefined;
	return JSON.parse(call.init.body) as unknown;
}

function installFetch(
	handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): FetchCall[] {
	const calls: FetchCall[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		calls.push({ url, init });
		return await handler(url, init);
	});
	vi.stubGlobal("fetch", fetchMock);
	return calls;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("web bridge parity routes and events", () => {
	it("fetches commands, answers and cancels secrets, and flushes drafts with keepalive", async () => {
		const calls = installFetch((url) => {
			if (url === "/api/workspaces/team%20one/commands") {
				return jsonResponse({
					commands: [
						{
							name: "review",
							description: "Review diff",
							argumentHint: "[paths]",
							source: "workspace",
						},
					],
				});
			}
			if (url.includes("/secrets/s%201")) {
				return jsonResponse({
					restartRequired: true,
					restartKind: "worker",
					cancelled: true,
				});
			}
			if (url.endsWith("/draft")) {
				return jsonResponse({ text: "hi", attachments: [], updatedAt: 10 });
			}
			return jsonResponse({});
		});
		const bridge = createWebBridge();
		await expect(bridge.fetchCommands("team one")).resolves.toEqual([
			{
				name: "review",
				description: "Review diff",
				argumentHint: "[paths]",
				source: "workspace",
			},
		]);
		await expect(
			bridge.answerSecretRequest("team one", "c 1", "s 1", {
				value: "v",
				description: "token",
				hosts: ["api.example"],
				scope: "workspace",
				substitution: { headers: true, query: true, body: false },
				placeholder: "123456789",
				format: "9-digit ID number",
			}),
		).resolves.toEqual({ restartRequired: true, restartKind: "worker" });
		await expect(bridge.cancelSecretRequest("team one", "c 1", "s 1")).resolves.toBeUndefined();
		await bridge.saveDraft(
			"team one",
			"c 1",
			"hi",
			[{ id: "a1", name: "a.txt", size: 2, mime: "text/plain" }],
			true,
		);
		await bridge.saveDraft("team one", "c 1", "hi", []);

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"GET /api/workspaces/team%20one/commands",
			"POST /api/workspaces/team%20one/conversations/c%201/secrets/s%201",
			"POST /api/workspaces/team%20one/conversations/c%201/secrets/s%201",
			"POST /api/workspaces/team%20one/conversations/c%201/draft",
			"POST /api/workspaces/team%20one/conversations/c%201/draft",
		]);
		expect(bodyOf(calls[1])).toEqual({
			value: "v",
			description: "token",
			hosts: ["api.example"],
			scope: "workspace",
			substitution: { headers: true, query: true, body: false },
			placeholder: "123456789",
			format: "9-digit ID number",
		});
		expect(bodyOf(calls[2])).toEqual({ cancelled: true });
		expect(calls[3]?.init?.keepalive).toBe(true);
		expect(calls[4]?.init?.keepalive).toBeUndefined();
	});

	it("maps a secret frame on the workspace stream to a secret event", async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						'event: frame\ndata: {"type":"secret","conversationId":"c1","secret":{"kind":"request","requestId":"s1","name":"TOKEN","hosts":["github.com"]}}\n\n',
					),
				);
			},
		});
		installFetch(
			() =>
				new Response(stream, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				}),
		);
		const bridge = createWebBridge();
		const seen: GatewayEvent[] = [];
		const off = await bridge.subscribeGateway("personal", "c1", true, (event) =>
			seen.push(event),
		);
		await vi.waitFor(() => expect(seen).toHaveLength(1));
		expect(seen[0]).toEqual({
			kind: "secret",
			workspace: "personal",
			conversation: "c1",
			data: {
				kind: "request",
				requestId: "s1",
				name: "TOKEN",
				hosts: ["github.com"],
			},
		});
		await Promise.resolve(off());
	});
});

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauriMocks.listen }));

describe("tauri bridge parity methods", () => {
	beforeEach(() => {
		tauriMocks.invoke.mockReset();
		tauriMocks.listen.mockReset();
	});

	it("invokes fetch, answer and cancel commands and parses the replies", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "fetch_commands") {
				return {
					commands: [{ name: "compact", description: "Compact", source: "builtin" }],
				};
			}
			if (command === "answer_secret_request") {
				return { restartRequired: true, restartKind: "sandbox" };
			}
			return undefined;
		});
		const { createTauriBridge } = await import("../bridgeTauri");
		const bridge = createTauriBridge();
		await expect(bridge.fetchCommands("personal")).resolves.toEqual([
			{ name: "compact", description: "Compact", source: "builtin" },
		]);
		await expect(
			bridge.answerSecretRequest("personal", "c1", "s1", {
				value: "v",
				description: "token",
				hosts: [],
				scope: "workspace",
				substitution: { headers: true, query: false, body: false },
			}),
		).resolves.toEqual({ restartRequired: true, restartKind: "sandbox" });
		await bridge.cancelSecretRequest("personal", "c1", "s1");
		expect(tauriMocks.invoke.mock.calls.map((call) => call[0])).toEqual([
			"fetch_commands",
			"answer_secret_request",
			"cancel_secret_request",
		]);
	});

	it("normalises a secret frame from the gateway stream", async () => {
		tauriMocks.invoke.mockResolvedValue(undefined);
		let emit: ((payload: unknown) => void) | undefined;
		tauriMocks.listen.mockImplementation(
			async (_event: string, callback: (item: { payload: unknown }) => void) => {
				emit = (payload) => callback({ payload });
				return vi.fn();
			},
		);
		const { createTauriBridge } = await import("../bridgeTauri");
		const bridge = createTauriBridge();
		const seen: GatewayEvent[] = [];
		const stop = await bridge.subscribeGateway("personal", "c1", true, (event) =>
			seen.push(event),
		);
		emit?.({
			kind: "frame",
			workspace: "personal",
			conversation: "c1",
			data: {
				type: "secret",
				conversationId: "c1",
				secret: { kind: "request", requestId: "s1", name: "TOKEN" },
			},
		});
		expect(seen).toEqual([
			{
				kind: "secret",
				workspace: "personal",
				conversation: "c1",
				data: { kind: "request", requestId: "s1", name: "TOKEN" },
			},
		]);
		await stop();
	});
});
