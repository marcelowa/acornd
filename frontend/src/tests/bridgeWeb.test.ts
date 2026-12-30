import { afterEach, describe, expect, it, vi } from "vitest";
import {
	errorCode,
	errorSentence,
	errorStatus,
	type GatewayEvent,
	type LifecycleEvent,
} from "../bridge";
import { createWebBridge, SseParser, WEB_WIDE_MIN_WIDTH } from "../bridgeWeb";
import { defaultHostCapabilities } from "../capabilities";

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

function urlOf(input: RequestInfo | URL): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function installFetch(
	handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: FetchCall[] } {
	const calls: FetchCall[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = urlOf(input);
		calls.push({ url, init });
		return await handler(url, init);
	});
	vi.stubGlobal("fetch", fetchMock);
	return { calls };
}

function jsonResponse(
	value: unknown,
	status = 200,
	headers: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

function textResponse(text: string, status: number): Response {
	return new Response(text, { status, headers: { "content-type": "text/plain" } });
}

function sseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function bodyOf(call: FetchCall | undefined): unknown {
	if (call?.init?.body === undefined || typeof call.init.body !== "string") return undefined;
	return JSON.parse(call.init.body) as unknown;
}

function setDocumentHidden(hidden: boolean): void {
	Object.defineProperty(document, "hidden", {
		configurable: true,
		get: () => hidden,
	});
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => (hidden ? "hidden" : "visible"),
	});
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	window.history.replaceState({}, "", "/");
	Reflect.deleteProperty(window, "matchMedia");
	Reflect.deleteProperty(window, "isSecureContext");
	Reflect.deleteProperty(navigator, "credentials");
	Object.defineProperty(document, "hidden", { configurable: true, value: false });
	Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

describe("web capabilities, layout and lifecycle", () => {
	it("reports web capabilities", async () => {
		const bridge = createWebBridge();
		await expect(bridge.capabilities()).resolves.toEqual(defaultHostCapabilities("web"));
		expect(bridge.kind).toBe("web");
	});

	it("derives layout from the viewport and emits changes on resize", () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		const bridge = createWebBridge();
		expect(bridge.layoutMode()).toBe("compact");
		const seen: string[] = [];
		const off = bridge.onLayoutChange((mode) => seen.push(mode));
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: WEB_WIDE_MIN_WIDTH + 100,
		});
		window.dispatchEvent(new Event("resize"));
		expect(seen).toEqual(["wide"]);
		expect(bridge.layoutMode()).toBe("wide");
		off();
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		window.dispatchEvent(new Event("resize"));
		expect(seen).toEqual(["wide"]);
		expect(bridge.layoutMode()).toBe("compact");
	});

	it("derives input capabilities from pointer and hover media queries", async () => {
		const lists: Array<{ query: string; matches: boolean; listeners: Array<() => void> }> = [];
		const active = new Set(["(pointer: fine)", "(any-pointer: fine)", "(hover: hover)"]);
		const matchMedia = vi.fn((query: string) => {
			const entry = {
				query,
				matches: active.has(query),
				listeners: [] as Array<() => void>,
				media: query,
				onchange: null,
				addEventListener: (_type: string, listener: () => void) => {
					entry.listeners.push(listener);
				},
				removeEventListener: (_type: string, listener: () => void) => {
					entry.listeners = entry.listeners.filter((item) => item !== listener);
				},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => true,
			};
			lists.push(entry);
			return entry as unknown as MediaQueryList;
		});
		vi.stubGlobal("matchMedia", matchMedia);
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: matchMedia,
		});
		const bridge = createWebBridge();
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
		const seen: string[] = [];
		const off = bridge.onInputCapabilitiesChange((input) => seen.push(input.pointer));
		active.clear();
		active.add("(pointer: coarse)");
		active.add("(any-pointer: coarse)");
		active.add("(hover: none)");
		for (const entry of lists) {
			entry.matches = active.has(entry.query);
			for (const listener of [...entry.listeners]) listener();
		}
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(seen.at(-1)).toBe("coarse");
		off();
	});

	it("emits visibility, network and deep-link lifecycle events", async () => {
		const bridge = createWebBridge();
		const events: LifecycleEvent[] = [];
		const off = await bridge.onLifecycle((event) => events.push(event));
		setDocumentHidden(true);
		document.dispatchEvent(new Event("visibilitychange"));
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		window.dispatchEvent(new Event("offline"));
		window.dispatchEvent(new Event("online"));
		window.history.replaceState({}, "", "/c/team/7");
		window.dispatchEvent(new PopStateEvent("popstate"));
		expect(events).toEqual([
			{ kind: "foreground" },
			{ kind: "background" },
			{ kind: "resume" },
			{ kind: "network", online: false },
			{ kind: "network", online: true },
			{ kind: "deep-link", url: `${window.location.origin}/c/team/7` },
		]);
		off();
		setDocumentHidden(true);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(events).toHaveLength(6);
	});
});

describe("session, claim and cookies", () => {
	it("uses same-origin cookie credentials for probe, claim, sign-in and sign-out", async () => {
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/session" && method === "GET") {
				return jsonResponse({
					setup: true,
					owner: "",
					email: "",
					signedIn: false,
					verified: false,
				});
			}
			if (url === "/api/setup/claim" && method === "POST") {
				return jsonResponse({ email: "ada@example.com", name: "Ada" }, 200, {
					"set-cookie": "acornd_session=secret; Path=/; HttpOnly",
				});
			}
			if (url === "/api/session/token" && method === "POST") {
				return jsonResponse({
					setup: false,
					owner: "ada@example.com",
					email: "ada@example.com",
					signedIn: true,
					verified: true,
				});
			}
			if (url === "/api/session" && method === "DELETE") {
				return jsonResponse({
					setup: false,
					owner: "ada@example.com",
					email: "",
					signedIn: false,
					verified: false,
				});
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		await expect(bridge.probeGateway("https://elsewhere.example")).resolves.toEqual({
			setup: true,
			email: "",
			signedIn: false,
			verified: false,
		});
		await expect(
			bridge.claimGateway(
				"https://elsewhere.example",
				"K7QM",
				"ada@example.com",
				"Ada",
				"a long password",
			),
		).resolves.toMatchObject({
			address: window.location.origin,
			email: "ada@example.com",
			setup: false,
		});
		await expect(bridge.signIn("install-token")).resolves.toMatchObject({ signedIn: true });
		await expect(bridge.signOut()).resolves.toMatchObject({ signedIn: false });

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"GET /api/session",
			"POST /api/setup/claim",
			"POST /api/session/token",
			"DELETE /api/session",
		]);
		for (const call of calls) {
			expect(call.init?.credentials).toBe("include");
			expect(call.url.startsWith("/")).toBe(true);
			expect(call.url).not.toContain("elsewhere");
			const headers = call.init?.headers as Record<string, string> | undefined;
			expect(headers?.authorization).toBeUndefined();
		}
		expect(bodyOf(calls[1])).toEqual({
			code: "K7QM",
			email: "ada@example.com",
			name: "Ada",
			password: "a long password",
			client: "web",
		});
		expect(bodyOf(calls[2])).toEqual({ secret: "install-token", client: "web" });
		expect(window.localStorage.length).toBe(0);
	});

	it("reports session-lost on protected 401s but keeps 403 and sign-in refusals as sentences", async () => {
		const handler = (url: string, init: RequestInit | undefined): Response => {
			if (url === "/api/session/token") return textResponse("wrong secret", 401);
			if (url === "/api/setup/claim") return textResponse("wrong setup code", 401);
			if (url === "/api/workspaces") {
				return init?.method === "POST"
					? textResponse("no cookie", 401)
					: textResponse("this is the install's own business", 403);
			}
			return textResponse("unexpected", 404);
		};
		installFetch(handler);
		const bridge = createWebBridge();
		const lost = vi.fn();
		const off = await bridge.onSessionLost(lost);
		await expect(bridge.signIn("wrong")).rejects.toThrow("wrong secret");
		await expect(
			bridge.claimGateway("", "bad", "ada@example.com", "Ada", "a long password"),
		).rejects.toThrow("wrong setup code");
		await expect(bridge.listWorkspaces()).rejects.toThrow("this is the install's own business");
		expect(lost).not.toHaveBeenCalled();
		await expect(bridge.createWorkspace({ name: "room" })).rejects.toThrow("no cookie");
		expect(lost).toHaveBeenCalledTimes(1);
		off();
	});
});

describe("HTTP bridge routes and bodies", () => {
	it("covers workspaces, runs and support preview", async () => {
		const listing = {
			workspacesDir: "/srv/ws",
			workspaces: [{ name: "personal", title: "Personal", personal: true }],
			engines: [{ name: "bwrap", installed: true, isolated: true }],
		};
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/workspaces" && method === "GET") return jsonResponse(listing);
			if (url === "/api/runs" && method === "GET") {
				return jsonResponse({
					runs: [
						{
							workspace: "personal",
							conversationId: "1",
							title: "One",
							running: true,
						},
					],
				});
			}
			if (url === "/api/workspaces/team%20one/status") {
				return jsonResponse({ status: "opening", stage: "pulling" });
			}
			if (url === "/api/workspaces/team%20one/state") {
				return jsonResponse({ workspace: { name: "team one" } });
			}
			if (url === "/api/workspaces/team%20one/support/preview") {
				return jsonResponse({
					workspace: "team one",
					created: "2026-01-01T00:00:00Z",
					files: [{ name: "state.json", size: 12 }],
					redactions: ["tokens"],
					warnings: [],
				});
			}
			return jsonResponse(listing);
		});
		const bridge = createWebBridge();
		await expect(bridge.workspaceListing()).resolves.toMatchObject({
			workspacesDir: "/srv/ws",
		});
		await expect(bridge.listRuns()).resolves.toMatchObject({ runs: [{ conversationId: "1" }] });
		await expect(bridge.loadWorkspaceStatus("team one")).resolves.toEqual({
			status: "opening",
			stage: "pulling",
		});
		await expect(bridge.loadWorkspace("team one")).resolves.toEqual({
			workspace: { name: "team one" },
		});
		await expect(bridge.workspaceSupportPreview("team one")).resolves.toMatchObject({
			workspace: "team one",
			redactions: ["tokens"],
		});
		await bridge.createWorkspace({ name: "room", title: "Room" });
		await bridge.updateWorkspace("team one", { title: "Team", keep_alive: true });
		await bridge.removeWorkspace("team one");
		await bridge.addWorkspaceMember("team one", "ada@example.com");
		await bridge.removeWorkspaceMember("team one", "ada@example.com");

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"GET /api/workspaces",
			"GET /api/runs",
			"GET /api/workspaces/team%20one/status",
			"GET /api/workspaces/team%20one/state",
			"GET /api/workspaces/team%20one/support/preview",
			"POST /api/workspaces",
			"POST /api/workspaces/team%20one/update",
			"POST /api/workspaces/team%20one/remove",
			"POST /api/workspaces/team%20one/members",
			"DELETE /api/workspaces/team%20one/members/ada%40example.com",
		]);
		expect(bodyOf(calls[5])).toEqual({ name: "room", title: "Room" });
		expect(bodyOf(calls[6])).toEqual({ title: "Team", keep_alive: true });
		expect(bodyOf(calls[7])).toEqual({});
		expect(bodyOf(calls[8])).toEqual({ email: "ada@example.com" });
	});

	it("covers conversation reads, writes, entries and pins", async () => {
		const state = { workspace: { name: "personal" }, conversations: [] };
		const { calls } = installFetch((url) => {
			if (url.includes("/entries?")) {
				return jsonResponse({ entries: [{ id: 9 }], next: "8", hasMore: true });
			}
			if (url.includes("/compact-preview")) {
				return jsonResponse({ conversationId: "c 1", entries: 4, turns: 2 });
			}
			if (url.includes("/draft")) {
				return jsonResponse({ text: "hi", attachments: [], updatedAt: 42 });
			}
			return jsonResponse(state);
		});
		const bridge = createWebBridge();
		await bridge.createConversation("personal");
		await bridge.selectConversation("personal", "c 1");
		await bridge.sendMessage("personal", "c 1", "hello");
		await bridge.sendMessage("personal", "c 1", "wait", "steer", ["a1"]);
		await bridge.withdrawSubmission("personal", "c 1", "s 1");
		await bridge.abortConversation("personal", "c 1");
		await bridge.renameConversation("personal", "c 1", "New");
		await bridge.hideConversation("personal", "c 1", true);
		await bridge.forkConversation("personal", "c 1", "4");
		await bridge.compactConversation("personal", "c 1");
		await expect(bridge.compactPreview("personal", "c 1")).resolves.toMatchObject({
			entries: 4,
			turns: 2,
		});
		await expect(bridge.loadEntries("personal", "c 1", "10", 25)).resolves.toEqual({
			entries: [{ id: 9 }],
			next: "8",
			hasMore: true,
		});
		await expect(
			bridge.saveDraft("personal", "c 1", "hi", [
				{ id: "a1", name: "a.txt", size: 2, mime: "text/plain" },
			]),
		).resolves.toMatchObject({ text: "hi" });
		await bridge.setConversationAgent("personal", "c 1", {
			provider: "anthropic",
			modelId: null,
			thinkingLevel: undefined,
			definition: "",
		});

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"POST /api/workspaces/personal/conversations",
			"POST /api/workspaces/personal/conversations/c%201/select",
			"POST /api/workspaces/personal/conversations/c%201/messages",
			"POST /api/workspaces/personal/conversations/c%201/messages",
			"POST /api/workspaces/personal/conversations/c%201/inbox/s%201/withdraw",
			"POST /api/workspaces/personal/conversations/c%201/abort",
			"POST /api/workspaces/personal/conversations/c%201/rename",
			"POST /api/workspaces/personal/conversations/c%201/hide",
			"POST /api/workspaces/personal/conversations/c%201/fork",
			"POST /api/workspaces/personal/conversations/c%201/compact",
			"POST /api/workspaces/personal/conversations/c%201/compact-preview",
			"GET /api/workspaces/personal/conversations/c%201/entries?before=10&limit=25",
			"POST /api/workspaces/personal/conversations/c%201/draft",
			"POST /api/workspaces/personal/conversations/c%201/agent",
		]);
		expect(bodyOf(calls[2])).toEqual({ text: "hello", whenBusy: "followUp", attachments: [] });
		expect(bodyOf(calls[3])).toEqual({
			text: "wait",
			whenBusy: "steer",
			attachments: ["a1"],
		});
		expect(bodyOf(calls[6])).toEqual({ title: "New" });
		expect(bodyOf(calls[7])).toEqual({ hidden: true });
		expect(bodyOf(calls[8])).toEqual({ at: "4" });
		expect(bodyOf(calls[12])).toEqual({
			text: "hi",
			attachments: [{ id: "a1", name: "a.txt", size: 2, mime: "text/plain" }],
		});
		expect(bodyOf(calls[13])).toEqual({ provider: "anthropic", definition: "" });
	});

	it("covers providers, defaults, agents, secrets, people, updates and remote", async () => {
		const { calls } = installFetch((url, init) => {
			if (url === "/api/providers/catalog?workspace=personal") {
				return jsonResponse({ providers: [] });
			}
			if (url === "/api/providers/allowlist" && init?.method === "PUT") {
				return jsonResponse({ providers: { openai: ["gpt"] } });
			}
			if (url.endsWith("/providers/login")) {
				return jsonResponse({ status: "started", authId: "auth-1" }, 202);
			}
			if (url === "/api/workspaces/personal/agents") {
				return jsonResponse({ defaults: [], skills: [], agents: [] });
			}
			if (url === "/api/workspaces/personal/secrets") {
				return jsonResponse({
					workspace: { name: "personal", path: "/w" },
					global: [],
					own: [],
					effective: [],
				});
			}
			if (url === "/api/people") {
				return jsonResponse({ people: [] });
			}
			if (url.startsWith("/api/update/")) {
				return jsonResponse({ current: "v1", latest: "v2", available: true });
			}
			if (url === "/api/remote") {
				return jsonResponse({ configured: false });
			}
			if (url === "/api/remote/preview") {
				return jsonResponse({ zones: [{ name: "a.app", id: "z1", accountId: "a1" }] });
			}
			if (url === "/api/remote/apply") {
				return jsonResponse({ configured: true, restartRequired: true });
			}
			if (url === "/api/remote/enable") return jsonResponse({ restarting: true });
			if (url === "/api/remote/check") {
				return jsonResponse({
					ok: true,
					status: 200,
					detail: "the hostname answers as this acornd",
				});
			}
			if (url === "/api/defaults/model" || url.includes("/default-")) {
				return jsonResponse({
					workspaceDefaults: {},
					installDefaults: {},
					defaultThinking: "",
					defaultAgent: "",
					origins: {},
					defaults: [],
					agents: [],
					skills: [],
					admin: true,
				});
			}
			if (url.endsWith("/agents/reload")) {
				return jsonResponse({
					workspaceDefaults: {},
					installDefaults: {},
					defaultThinking: "",
					defaultAgent: "",
					origins: {},
					defaults: [],
					agents: [],
					skills: [],
					admin: true,
				});
			}
			return jsonResponse({});
		});
		const bridge = createWebBridge();
		await bridge.providerCatalog("personal");
		await bridge.providerAllowlist();
		await bridge.setProviderAllowlist("openai", ["gpt"]);
		await expect(bridge.startProviderLogin("personal", "openai", "api_key")).resolves.toBe(
			"auth-1",
		);
		await bridge.logoutProvider("personal", "openai");
		await bridge.refreshProviders("personal");
		await bridge.answerProviderAuth("personal", "auth-1", "p1", "code", false);
		await bridge.cancelProviderAuth("personal", "auth-1");
		await bridge.setInstallDefaultModel("anthropic", "sonnet");
		await bridge.setInstallDefaultThinking("high");
		await bridge.setInstallDefaultAgent("reviewer");
		await bridge.setWorkspaceDefaultModel("personal", "openai", "gpt");
		await bridge.setWorkspaceDefaultThinking("personal", "low");
		await bridge.setWorkspaceDefaultAgent("personal", "general");
		await expect(bridge.workspaceAgents("personal")).resolves.toMatchObject({ agents: [] });
		await bridge.reloadAgents("personal");
		await expect(bridge.listSecrets("personal")).resolves.toMatchObject({ effective: [] });
		await bridge.putSecret("personal", "workspace", {
			name: "TOKEN",
			value: "v",
			hosts: ["api.example"],
		});
		await bridge.putSecret("personal", "global", { name: "GLOBAL", value: "v" });
		await bridge.rotateSecret("personal", "workspace", "TOKEN", "v2");
		await bridge.deleteSecret("personal", "global", "GLOBAL");
		await expect(bridge.listPeople()).resolves.toEqual({ people: [] });
		await bridge.addPerson({ email: "ada@example.com" });
		await bridge.revokePerson("ada@example.com");
		await bridge.restorePerson("ada@example.com");
		await bridge.setPersonModels("ada@example.com", ["openai/gpt"]);
		await bridge.setPersonCanCreate("ada@example.com", false);
		await expect(bridge.updateStatus()).resolves.toMatchObject({ available: true });
		await bridge.checkUpdate();
		await bridge.applyUpdate({ tag: "v2", drain: "stop", cleanVMs: true });
		await bridge.applyUpdate();
		await bridge.restartUpdate();
		await bridge.rollbackUpdate();
		await bridge.setUpdateSettings({ autoCheck: false });
		await expect(bridge.remoteStatus()).resolves.toMatchObject({ configured: false });
		await expect(bridge.remotePreview("cf-token")).resolves.toMatchObject({
			zones: [{ name: "a.app" }],
		});
		await expect(
			bridge.remoteApply("console.example.com", "example.com", "cf-token"),
		).resolves.toMatchObject({ configured: true, restartRequired: true });
		await expect(bridge.remoteEnable()).resolves.toEqual({ restarting: true });
		await expect(bridge.remoteCheck()).resolves.toEqual({
			ok: true,
			status: 200,
			detail: "the hostname answers as this acornd",
		});

		const lines = calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`);
		expect(lines).toContain("PUT /api/providers/allowlist");
		expect(lines).toContain("POST /api/secrets");
		expect(lines).toContain("POST /api/workspaces/personal/secrets");
		expect(lines).toContain("POST /api/workspaces/personal/secrets/TOKEN/rotate");
		expect(lines).toContain("DELETE /api/secrets/GLOBAL");
		expect(lines).toContain("POST /api/people/ada%40example.com/can_create");
		expect(lines).toContain("POST /api/update/settings");
		expect(lines).not.toContain("POST /api/remote/forget-token");
		const updateApply = calls.filter(
			(call) => call.url === "/api/update/apply" && call.init?.method === "POST",
		);
		expect(bodyOf(updateApply[0])).toEqual({ tag: "v2", drain: "stop", cleanVMs: true });
		expect(bodyOf(updateApply[1])).toEqual({});
		expect(bodyOf(calls.find((call) => call.url === "/api/update/settings"))).toEqual({
			autoCheck: false,
		});
		expect(
			bodyOf(calls.find((call) => call.url === "/api/people/ada%40example.com/models")),
		).toEqual({
			models: ["openai/gpt"],
		});
	});
});

describe("link redemption and People link routes", () => {
	it("redeems a link and calls the owner People link actions", async () => {
		const link = {
			people: [
				{
					email: "ana@example.com",
					role: "member",
					state: "invited",
					has_password: false,
					link: { kind: "invite", expires: "2026-12-24T12:00:00Z" },
				},
			],
			url: "/invite#ABCDEFGH23456789",
			code: "ABCD-EFGH-2345-6789",
			expires: "2026-12-24T12:00:00Z",
		};
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/links/redeem" && method === "POST") {
				return jsonResponse({
					setup: false,
					email: "ana@example.com",
					signedIn: true,
					verified: true,
				});
			}
			if (url === "/api/people" && method === "POST") return jsonResponse(link);
			if (url.endsWith("/invite") && method === "POST") return jsonResponse(link);
			if (url.endsWith("/reset") && method === "POST") {
				return jsonResponse({
					...link,
					url: "/reset#JKMNPRSTUVWXYZ23",
					code: "JKMN-PRST-UVWX-YZ23",
				});
			}
			if (url.endsWith("/sessions/revoke") && method === "POST") {
				return jsonResponse({ people: link.people });
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		await expect(bridge.redeemLink("ABCDEFGH23456789", "a long password")).resolves.toEqual({
			setup: false,
			email: "ana@example.com",
			signedIn: true,
			verified: true,
		});
		await expect(bridge.addPerson({ email: "ana@example.com" })).resolves.toMatchObject({
			url: "/invite#ABCDEFGH23456789",
			code: "ABCD-EFGH-2345-6789",
			expires: "2026-12-24T12:00:00Z",
		});
		await expect(bridge.createInviteLink("ana@example.com")).resolves.toMatchObject({
			url: "/invite#ABCDEFGH23456789",
		});
		await expect(bridge.createResetLink("ana@example.com")).resolves.toMatchObject({
			url: "/reset#JKMNPRSTUVWXYZ23",
		});
		await expect(bridge.revokePersonSessions("ana@example.com")).resolves.toMatchObject({
			people: [{ email: "ana@example.com" }],
		});
		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"POST /api/links/redeem",
			"POST /api/people",
			"POST /api/people/ana%40example.com/invite",
			"POST /api/people/ana%40example.com/reset",
			"POST /api/people/ana%40example.com/sessions/revoke",
		]);
		expect(bodyOf(calls[0])).toEqual({
			token: "ABCDEFGH23456789",
			password: "a long password",
			client: "web",
		});
	});
});

describe("session, account and device bridge methods", () => {
	const session = {
		setup: false,
		email: "ada@example.com",
		signedIn: true,
		verified: true,
	};
	const devices = {
		devices: [
			{
				id: "dev 1",
				client: "desktop",
				label: "Studio",
				created: "2026-12-01T10:00:00Z",
				last_seen: "2026-12-23T12:00:00Z",
				expires_at: "2027-06-21T12:00:00Z",
				current: true,
			},
		],
		sessions: [{ id: "legacy-duplicate" }],
	};

	it("signs in by password and token, verifies, lists devices, revokes, signs out all and changes password", async () => {
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/session" && method === "POST") return jsonResponse(session);
			if (url === "/api/session/token" && method === "POST") return jsonResponse(session);
			if (url === "/api/session/verify" && method === "POST") return jsonResponse(session);
			if (url === "/api/session/devices" && method === "GET") return jsonResponse(devices);
			if (url === "/api/session/devices/dev%202" && method === "DELETE") {
				return jsonResponse({ devices: devices.devices });
			}
			if (url === "/api/session/sign-out-all" && method === "POST") {
				return jsonResponse({ ...session, signedIn: false, email: "" });
			}
			if (url === "/api/account/password" && method === "POST") return jsonResponse(session);
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		await expect(bridge.signInPassword("ada@example.com", "a long password")).resolves.toEqual(
			session,
		);
		await expect(bridge.signInToken("install-token")).resolves.toEqual(session);
		await expect(bridge.verifySession("a long password")).resolves.toEqual(session);
		await expect(bridge.listSessions()).resolves.toEqual({ devices: devices.devices });
		await expect(bridge.revokeSession("dev 2")).resolves.toEqual({ devices: devices.devices });
		await expect(bridge.signOutAll()).resolves.toMatchObject({ signedIn: false });
		await expect(bridge.changePassword("a new long password")).resolves.toEqual(session);

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"POST /api/session",
			"POST /api/session/token",
			"POST /api/session/verify",
			"GET /api/session/devices",
			"DELETE /api/session/devices/dev%202",
			"POST /api/session/sign-out-all",
			"POST /api/account/password",
		]);
		expect(bodyOf(calls[0])).toEqual({
			email: "ada@example.com",
			password: "a long password",
			client: "web",
		});
		expect(bodyOf(calls[1])).toEqual({ secret: "install-token", client: "web" });
		expect(bodyOf(calls[2])).toEqual({ password: "a long password" });
		expect(bodyOf(calls[5])).toEqual({});
		expect(bodyOf(calls[6])).toEqual({ password: "a new long password" });
		for (const call of calls) expect(call.init?.credentials).toBe("include");
	});

	it("exposes step_up_required with status 403 and keeps the server message", async () => {
		installFetch(() => {
			return new Response(
				JSON.stringify({
					error: "step_up_required",
					message:
						"confirm your password to continue: this action needs a recent sign-in",
				}),
				{ status: 403, headers: { "content-type": "application/json" } },
			);
		});
		const bridge = createWebBridge();
		let caught: unknown;
		try {
			await bridge.changePassword("a new long password");
		} catch (error) {
			caught = error;
		}
		expect(errorCode(caught)).toBe("step_up_required");
		expect(errorStatus(caught)).toBe(403);
		expect(errorSentence(caught)).toBe(
			"confirm your password to continue: this action needs a recent sign-in",
		);
	});

	it("keeps verify password failures from marking the session lost and reports a revoked current device", async () => {
		const currentLost = vi.fn();
		let mode: "verify" | "revoke" = "verify";
		installFetch((url) => {
			if (mode === "verify") return textResponse("that password was not right", 401);
			if (url === "/api/session/devices/dev-1") {
				return jsonResponse({ devices: [] });
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		const off = await bridge.onSessionLost(currentLost);
		await expect(bridge.verifySession("wrong password")).rejects.toThrow(
			"that password was not right",
		);
		expect(currentLost).not.toHaveBeenCalled();
		mode = "revoke";
		await expect(bridge.revokeSession("dev-1")).resolves.toEqual({ devices: [] });
		expect(currentLost).toHaveBeenCalledTimes(1);
		off();
	});
});

describe("attachments, downloads and provider auth", () => {
	it("uploads a browser File as multipart with cookies", async () => {
		const { calls } = installFetch((url) => {
			if (url === "/api/workspaces/personal/attachments") {
				return jsonResponse(
					{ id: "att-1", name: "photo.png", size: 4, mime: "image/png" },
					201,
				);
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		const file = new File([new Uint8Array([1, 2, 3, 4])], "photo.png", {
			type: "image/png",
		});
		await expect(bridge.uploadAttachmentFile("personal", file)).resolves.toEqual({
			id: "att-1",
			name: "photo.png",
			size: 4,
			mime: "image/png",
		});
		expect(calls[0]?.url).toBe("/api/workspaces/personal/attachments");
		expect(calls[0]?.init?.method).toBe("POST");
		expect(calls[0]?.init?.credentials).toBe("include");
		const body = calls[0]?.init?.body;
		expect(body instanceof FormData).toBe(true);
		if (body instanceof FormData) {
			const uploaded = body.get("file");
			expect(uploaded).toBeInstanceOf(File);
			expect((uploaded as File).name).toBe("photo.png");
		}
		const headers = calls[0]?.init?.headers as Record<string, string> | undefined;
		expect(headers?.["content-type"]).toBeUndefined();
	});

	it("downloads the support bundle with cookies and a browser anchor", async () => {
		const createObjectURL = vi.fn(() => "blob:mock");
		const revokeObjectURL = vi.fn();
		Object.defineProperty(URL, "createObjectURL", {
			configurable: true,
			value: createObjectURL,
		});
		Object.defineProperty(URL, "revokeObjectURL", {
			configurable: true,
			value: revokeObjectURL,
		});
		const clicked: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			clicked.push(this.download);
		});
		const { calls } = installFetch(() => {
			return new Response(new Uint8Array([1, 2, 3]), {
				status: 200,
				headers: {
					"content-type": "application/gzip",
					"content-disposition":
						'attachment; filename="acornd-support-team-20260101-000000.tar.gz"',
				},
			});
		});
		const bridge = createWebBridge();
		await expect(bridge.downloadWorkspaceSupport("team one")).resolves.toEqual({
			path: "acornd-support-team-20260101-000000.tar.gz",
		});
		expect(calls[0]?.url).toBe("/api/workspaces/team%20one/support/bundle");
		expect(calls[0]?.init?.credentials).toBe("include");
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(clicked).toEqual(["acornd-support-team-20260101-000000.tar.gz"]);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
	});

	it("parses provider auth frames from the workspace stream", async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						'event: frame\ndata: {"type":"auth","authId":"auth-1","event":{"kind":"prompt","promptId":"p1","promptType":"text","message":"Code"}}\n\n',
					),
				);
			},
		});
		const { calls } = installFetch(
			() =>
				new Response(stream, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				}),
		);
		const bridge = createWebBridge();
		const seen: unknown[] = [];
		const off = await bridge.subscribeProviderAuth("personal", (payload) => seen.push(payload));
		await vi.waitFor(() => expect(seen).toHaveLength(1));
		expect(seen[0]).toEqual({
			kind: "auth",
			workspace: "personal",
			authId: "auth-1",
			event: {
				kind: "prompt",
				promptId: "p1",
				promptType: "text",
				message: "Code",
				placeholder: undefined,
				options: undefined,
			},
		});
		expect(calls[0]?.url).toBe("/api/workspaces/personal/stream");
		expect(calls[0]?.init?.credentials).toBe("include");
		await Promise.resolve(off());
	});
});

describe("SSE parsing, reconnect and lifecycle stop/resume", () => {
	it("parses chunked events, multiline data, comments and retry", () => {
		const parser = new SseParser();
		const messages = [
			...parser.push("event: state\nda"),
			...parser.push('ta: {"a":1}\n\n: keepalive\n\nretry: 2500\n\n'),
			...parser.push("event: frame\ndata: one\ndata: two\n"),
			...parser.finish(),
		];
		expect(messages).toEqual([
			{ event: "state", data: '{"a":1}' },
			{ event: "frame", data: "one\ntwo" },
		]);
		expect(parser.retry).toBe(2500);
	});

	it("reconnects after the stream closes and maps state, frame and ping events", async () => {
		let attempt = 0;
		const secondController: { current: ReadableStreamDefaultController<Uint8Array> | null } = {
			current: null,
		};
		const encoder = new TextEncoder();
		const { calls } = installFetch(() => {
			attempt += 1;
			if (attempt === 1) {
				return sseResponse([
					'retry: 15\nevent: state\ndata: {"n":1}\n\n',
					'event: frame\ndata: {"type":"view","value":{"entries":[]}}\n\n',
					'event: ping\ndata: {"at":1}\n\n',
				]);
			}
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					secondController.current = controller;
					controller.enqueue(
						encoder.encode(
							'event: frame\ndata: {"type":"view","value":{"entries":[{"id":1}]}}\n\n',
						),
					);
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		});
		const bridge = createWebBridge();
		const seen: GatewayEvent[] = [];
		const off = await bridge.subscribeGateway("team", "c1", true, (event) => seen.push(event));
		await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(4));
		expect(seen.map((event) => event.kind)).toEqual(["state", "frame", "ping", "frame"]);
		expect(seen[0]?.data).toEqual({ n: 1 });
		expect(seen[3]?.data).toMatchObject({ value: { entries: [{ id: 1 }] } });
		expect(calls.length).toBeGreaterThanOrEqual(2);
		expect(calls[0]?.url).toBe("/api/workspaces/team/stream?conversation=c1&pages=1");
		expect(calls[0]?.init?.credentials).toBe("include");
		expect(calls[0]?.init?.headers).toEqual({ accept: "text/event-stream" });
		secondController.current?.close();
		await Promise.resolve(off());
	});

	it("stops the stream while hidden and resumes on foreground", async () => {
		const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
		const signals: AbortSignal[] = [];
		const encoder = new TextEncoder();
		installFetch((_url, init) => {
			if (init?.signal !== null && init?.signal !== undefined) signals.push(init.signal);
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controllers.push(controller);
					controller.enqueue(encoder.encode('event: state\ndata: {"n":1}\n\n'));
					init?.signal?.addEventListener("abort", () => {
						try {
							controller.close();
						} catch {
							// The stream may already have closed.
						}
					});
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		});
		const bridge = createWebBridge();
		const events: LifecycleEvent[] = [];
		const offLifecycle = await bridge.onLifecycle((event) => events.push(event));
		const seen: GatewayEvent[] = [];
		const off = await bridge.subscribeGateway("personal", "c1", true, (event) =>
			seen.push(event),
		);
		await vi.waitFor(() => expect(seen).toHaveLength(1));
		expect(controllers).toHaveLength(1);
		setDocumentHidden(true);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(signals[0]?.aborted).toBe(true);
		expect(events).toContainEqual({ kind: "background" });
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(controllers).toHaveLength(1);
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await vi.waitFor(() => expect(controllers).toHaveLength(2));
		expect(events).toContainEqual({ kind: "resume" });
		await Promise.resolve(off());
		offLifecycle();
	});

	it("stops the stream offline and reconnects when the network returns", async () => {
		const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
		const signals: AbortSignal[] = [];
		const encoder = new TextEncoder();
		installFetch((_url, init) => {
			if (init?.signal !== null && init?.signal !== undefined) signals.push(init.signal);
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controllers.push(controller);
					controller.enqueue(encoder.encode('event: state\ndata: {"n":1}\n\n'));
					init?.signal?.addEventListener("abort", () => {
						try {
							controller.close();
						} catch {
							// The stream may already have closed.
						}
					});
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		});
		const bridge = createWebBridge();
		const events: LifecycleEvent[] = [];
		const offLifecycle = await bridge.onLifecycle((event) => events.push(event));
		const seen: GatewayEvent[] = [];
		const off = await bridge.subscribeGateway("personal", "c1", true, (event) =>
			seen.push(event),
		);
		await vi.waitFor(() => expect(seen).toHaveLength(1));
		window.dispatchEvent(new Event("offline"));
		expect(signals[0]?.aborted).toBe(true);
		expect(events).toContainEqual({ kind: "network", online: false });
		setDocumentHidden(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(controllers).toHaveLength(1);
		window.dispatchEvent(new Event("online"));
		await vi.waitFor(() => expect(controllers).toHaveLength(2));
		expect(events).toContainEqual({ kind: "network", online: true });
		await Promise.resolve(off());
		offLifecycle();
	});

	it("delivers the browser back event to listeners", async () => {
		const bridge = createWebBridge();
		const handler = vi.fn();
		const stop = await bridge.onBack(handler);
		window.dispatchEvent(new Event("acornd:back"));
		expect(handler).toHaveBeenCalledTimes(1);
		stop();
		window.dispatchEvent(new Event("acornd:back"));
		expect(handler).toHaveBeenCalledTimes(1);
	});
});

describe("update release routes", () => {
	it("reads releases with the pre-release flag, one release by tag and notes for tags", async () => {
		const { calls } = installFetch((url) => {
			if (url === "/api/update/releases?limit=20") {
				return jsonResponse({
					releases: [
						{
							tag: "v1.0.0",
							name: "v1.0.0",
							notes: "notes",
							publishedAt: "2026-12-14T09:00:00Z",
							prerelease: false,
							downloadSize: 10,
							workerSize: 2,
							relation: "newer",
						},
					],
				});
			}
			if (url === "/api/update/releases?limit=5&prerelease=1") {
				return jsonResponse({ releases: [{ tag: "v1.1.0-rc.1", prerelease: true }] });
			}
			if (url === "/api/update/releases/v1.0.0") {
				return jsonResponse({ tag: "v1.0.0", name: "v1.0.0", relation: "newer" });
			}
			if (url === "/api/update/notes?tags=v1.0.0%2Cv1.0.1") {
				return jsonResponse({ notes: { "v1.0.0": "notes" } });
			}
			return jsonResponse({});
		});
		const bridge = createWebBridge();
		await expect(bridge.updateReleases(false)).resolves.toMatchObject([
			{ tag: "v1.0.0", prerelease: false },
		]);
		await expect(bridge.updateReleases(true, 5)).resolves.toMatchObject([
			{ tag: "v1.1.0-rc.1", prerelease: true },
		]);
		await expect(bridge.updateRelease("v1.0.0")).resolves.toMatchObject({ tag: "v1.0.0" });
		await expect(bridge.updateNotes(["v1.0.0", "v1.0.1"])).resolves.toEqual({
			"v1.0.0": "notes",
		});
		await expect(bridge.updateNotes([])).resolves.toEqual({});
		expect(calls.map((call) => call.url)).toEqual([
			"/api/update/releases?limit=20",
			"/api/update/releases?limit=5&prerelease=1",
			"/api/update/releases/v1.0.0",
			"/api/update/notes?tags=v1.0.0%2Cv1.0.1",
		]);
	});
});

function bytesBuffer(...values: number[]): ArrayBuffer {
	return new Uint8Array(values).buffer;
}

function installPasskeyBrowser(): {
	create: ReturnType<typeof vi.fn>;
	get: ReturnType<typeof vi.fn>;
} {
	Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
	vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
	const create = vi.fn(async () => ({
		id: "AQID",
		rawId: bytesBuffer(1, 2, 3),
		type: "public-key",
		response: {
			clientDataJSON: bytesBuffer(4, 5, 6),
			attestationObject: bytesBuffer(7, 8, 9),
		},
		getClientExtensionResults: () => ({}),
	}));
	const get = vi.fn(async () => ({
		id: "AQID",
		rawId: bytesBuffer(1, 2, 3),
		type: "public-key",
		response: {
			clientDataJSON: bytesBuffer(4, 5, 6),
			authenticatorData: bytesBuffer(10),
			signature: bytesBuffer(11),
			userHandle: bytesBuffer(12),
		},
		getClientExtensionResults: () => ({}),
	}));
	Object.defineProperty(navigator, "credentials", {
		configurable: true,
		value: { create, get },
	});
	return { create, get };
}

const creationOptions = {
	rp: { name: "acornd", id: "console.example.com" },
	user: { id: "AQID", name: "ada@example.com", displayName: "Ada" },
	challenge: "AQID",
	pubKeyCredParams: [{ type: "public-key", alg: -7 }],
	excludeCredentials: [{ type: "public-key", id: "AQID" }],
};
const assertionOptions = {
	challenge: "AQID",
	rpId: "console.example.com",
	allowCredentials: [{ type: "public-key", id: "AQID" }],
	userVerification: "required",
};
const passkeyCreationCredential = {
	id: "AQID",
	rawId: "AQID",
	type: "public-key",
	response: { clientDataJSON: "BAUG", attestationObject: "BwgJ" },
	clientExtensionResults: {},
};
const passkeyAssertionCredential = {
	id: "AQID",
	rawId: "AQID",
	type: "public-key",
	response: {
		clientDataJSON: "BAUG",
		authenticatorData: "Cg",
		signature: "Cw",
		userHandle: "DA",
	},
	clientExtensionResults: {},
};

describe("desktop handoff browser routes", () => {
	it("posts approval info and decision with cookies and parses the answers", async () => {
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/desktop/handoff/info" && method === "POST") {
				return jsonResponse({
					label: "Studio Mac",
					status: "pending",
					expires_at: "2026-12-23T12:05:00Z",
				});
			}
			if (url === "/api/desktop/handoff/decision" && method === "POST") {
				return jsonResponse({ status: "approved" });
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge("mobile");
		await expect(bridge.desktopHandoffInfo("request-one")).resolves.toEqual({
			label: "Studio Mac",
			status: "pending",
			expiresAt: "2026-12-23T12:05:00Z",
		});
		await expect(bridge.desktopHandoffDecision("request-one", "approve")).resolves.toEqual({
			status: "approved",
		});
		expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
			"POST /api/desktop/handoff/info",
			"POST /api/desktop/handoff/decision",
		]);
		expect(bodyOf(calls[0])).toEqual({ request_id: "request-one" });
		expect(bodyOf(calls[1])).toEqual({
			request_id: "request-one",
			decision: "approve",
		});
		for (const call of calls) expect(call.init?.credentials).toBe("include");
	});

	it("keeps a desktop handoff refusal and rejects malformed answers", async () => {
		installFetch((url) => {
			if (url === "/api/desktop/handoff/info") {
				return textResponse(
					"this desktop sign-in expired or was cancelled: start again from the desktop app",
					410,
				);
			}
			if (url === "/api/desktop/handoff/decision") {
				return jsonResponse({ status: "approved" });
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		await expect(bridge.desktopHandoffInfo("request-one")).rejects.toThrow(
			"expired or was cancelled",
		);
		installFetch(() => jsonResponse({ label: "Studio", status: "strange", expires_at: "x" }));
		await expect(createWebBridge().desktopHandoffInfo("request-one")).rejects.toThrow(
			"invalid desktop sign-in response",
		);
		const web = createWebBridge();
		await expect(web.gateways.passkeyBegin({ name: "", address: "" })).rejects.toThrow(
			"desktop app",
		);
	});
});

describe("passkey ceremony routes", () => {
	it("runs login, verify, claim, link and account ceremonies with the right bodies", async () => {
		const { create, get } = installPasskeyBrowser();
		const session = {
			setup: false,
			email: "ada@example.com",
			signedIn: true,
			verified: true,
		};
		let passkeys = [
			{
				id: "pk-1",
				name: "Laptop",
				created: "2026-12-01T10:00:00Z",
				rp_id: "console.example.com",
			},
		];
		const { calls } = installFetch((url, init) => {
			const method = init?.method ?? "GET";
			if (url === "/api/session/passkey/begin" && method === "POST") {
				return jsonResponse({ ceremony: "login-ceremony", publicKey: assertionOptions });
			}
			if (url === "/api/session/passkey/finish" && method === "POST") {
				return jsonResponse(session);
			}
			if (url === "/api/session/verify/passkey/begin" && method === "POST") {
				return jsonResponse({ ceremony: "verify-ceremony", publicKey: assertionOptions });
			}
			if (url === "/api/session/verify/passkey/finish" && method === "POST") {
				return jsonResponse(session);
			}
			if (url === "/api/setup/claim/passkey/begin" && method === "POST") {
				return jsonResponse({ publicKey: creationOptions });
			}
			if (url === "/api/setup/claim/passkey/finish" && method === "POST") {
				return jsonResponse({ email: "ada@example.com", name: "Ada" });
			}
			if (url === "/api/links/redeem/passkey/begin" && method === "POST") {
				return jsonResponse({ publicKey: creationOptions });
			}
			if (url === "/api/links/redeem/passkey/finish" && method === "POST") {
				return jsonResponse(session);
			}
			if (url === "/api/account/passkeys" && method === "GET") {
				return jsonResponse({ passkeys });
			}
			if (url === "/api/account/passkeys/begin" && method === "POST") {
				return jsonResponse({ ceremony: "account-ceremony", publicKey: creationOptions });
			}
			if (url === "/api/account/passkeys/finish" && method === "POST") {
				passkeys = [
					...passkeys,
					{
						id: "pk-2",
						name: "Work key",
						created: "2026-12-23T10:00:00Z",
						rp_id: "console.example.com",
					},
				];
				return jsonResponse({ passkeys });
			}
			if (url === "/api/account/passkeys/pk-1/rename" && method === "POST") {
				passkeys = passkeys.map((passkey) =>
					passkey.id === "pk-1" ? { ...passkey, name: "Renamed" } : passkey,
				);
				return jsonResponse({ passkeys });
			}
			if (url === "/api/account/passkeys/pk-1" && method === "DELETE") {
				passkeys = passkeys.filter((passkey) => passkey.id !== "pk-1");
				return jsonResponse({ passkeys });
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		await expect(bridge.passkeysAvailable()).resolves.toBe(true);
		await expect(bridge.signInPasskey()).resolves.toEqual(session);
		await expect(bridge.verifySessionPasskey()).resolves.toEqual(session);
		await expect(
			bridge.claimGatewayPasskey(
				"https://console.example.com",
				"K7QM-2XPD",
				"ada@example.com",
				"Ada",
				{ passkeyName: "Laptop" },
			),
		).resolves.toMatchObject({
			email: "ada@example.com",
			name: "Ada",
			address: window.location.origin,
			setup: false,
		});
		await expect(
			bridge.redeemLinkPasskey("ABCDEFGH23456789", { passkeyName: "Phone" }),
		).resolves.toEqual(session);
		await expect(bridge.listPasskeys()).resolves.toEqual({
			passkeys: [
				{
					id: "pk-1",
					name: "Laptop",
					created: "2026-12-01T10:00:00Z",
					rp_id: "console.example.com",
				},
			],
		});
		await expect(bridge.addPasskey("Work key")).resolves.toMatchObject({
			passkeys: [
				expect.objectContaining({ id: "pk-1" }),
				expect.objectContaining({ id: "pk-2", name: "Work key" }),
			],
		});
		await expect(bridge.renamePasskey("pk-1", "Renamed")).resolves.toMatchObject({
			passkeys: expect.arrayContaining([
				expect.objectContaining({ id: "pk-1", name: "Renamed" }),
			]),
		});
		await expect(bridge.removePasskey("pk-1")).resolves.toMatchObject({
			passkeys: [expect.objectContaining({ id: "pk-2" })],
		});

		expect(calls.map((call) => `${call.init?.method ?? "GET"} ${call.url}`)).toEqual([
			"POST /api/session/passkey/begin",
			"POST /api/session/passkey/finish",
			"POST /api/session/verify/passkey/begin",
			"POST /api/session/verify/passkey/finish",
			"POST /api/setup/claim/passkey/begin",
			"POST /api/setup/claim/passkey/finish",
			"POST /api/links/redeem/passkey/begin",
			"POST /api/links/redeem/passkey/finish",
			"GET /api/account/passkeys",
			"POST /api/account/passkeys/begin",
			"POST /api/account/passkeys/finish",
			"POST /api/account/passkeys/pk-1/rename",
			"DELETE /api/account/passkeys/pk-1",
		]);
		expect(get).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(3);
		expect(bodyOf(calls[0])).toEqual({});
		expect(bodyOf(calls[1])).toEqual({
			ceremony: "login-ceremony",
			credential: passkeyAssertionCredential,
			client: "web",
		});
		expect(bodyOf(calls[2])).toEqual({});
		expect(bodyOf(calls[3])).toEqual({
			ceremony: "verify-ceremony",
			credential: passkeyAssertionCredential,
		});
		expect(bodyOf(calls[4])).toEqual({
			code: "K7QM-2XPD",
			email: "ada@example.com",
			name: "Ada",
		});
		expect(bodyOf(calls[5])).toEqual({
			code: "K7QM-2XPD",
			email: "ada@example.com",
			name: "Ada",
			passkey_name: "Laptop",
			credential: passkeyCreationCredential,
			client: "web",
		});
		expect(bodyOf(calls[6])).toEqual({ token: "ABCDEFGH23456789" });
		expect(bodyOf(calls[7])).toEqual({
			token: "ABCDEFGH23456789",
			passkey_name: "Phone",
			credential: passkeyCreationCredential,
			client: "web",
		});
		expect(bodyOf(calls[9])).toEqual({});
		expect(bodyOf(calls[10])).toEqual({
			ceremony: "account-ceremony",
			passkey_name: "Work key",
			credential: passkeyCreationCredential,
		});
		expect(bodyOf(calls[11])).toEqual({ name: "Renamed" });
		for (const call of calls) expect(call.init?.credentials).toBe("include");
	});

	it("keeps passkey finish refusals from marking the session lost", async () => {
		installPasskeyBrowser();
		const lost = vi.fn();
		installFetch((url) => {
			if (url === "/api/session/passkey/begin") {
				return jsonResponse({ ceremony: "login-ceremony", publicKey: assertionOptions });
			}
			if (url === "/api/session/passkey/finish") {
				return textResponse("that passkey could not sign in", 401);
			}
			if (url === "/api/session/verify/passkey/begin") {
				return jsonResponse({ ceremony: "verify-ceremony", publicKey: assertionOptions });
			}
			if (url === "/api/session/verify/passkey/finish") {
				return textResponse("that passkey was not right", 401);
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		const off = await bridge.onSessionLost(lost);
		await expect(bridge.signInPasskey()).rejects.toThrow("that passkey could not sign in");
		await expect(bridge.verifySessionPasskey()).rejects.toThrow("that passkey was not right");
		expect(lost).not.toHaveBeenCalled();
		off();
	});

	it("rejects a begin answer without the required ceremony id and stays unavailable off HTTPS", async () => {
		installPasskeyBrowser();
		installFetch(() => jsonResponse({ publicKey: assertionOptions }));
		const bridge = createWebBridge();
		await expect(bridge.signInPasskey()).rejects.toThrow("gateway: invalid passkey response");
		Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
		await expect(bridge.passkeysAvailable()).resolves.toBe(false);
	});
});

describe("gateway down responses", () => {
	const htmlError =
		"<!DOCTYPE html><html><head><title>Error</title></head><body>Cloudflare</body></html>";

	it("turns an HTML proxy error into gateway down and marks the web gateway offline", async () => {
		let failing = true;
		installFetch((url) => {
			if (url === "/api/workspaces") {
				return failing
					? new Response(htmlError, {
							status: 502,
							headers: { "content-type": "text/html" },
						})
					: jsonResponse({ workspacesDir: "", workspaces: [], engines: [] });
			}
			if (url === "/api/session") {
				return jsonResponse({
					setup: false,
					owner: "ada@example.com",
					email: "ada@example.com",
					signedIn: true,
					verified: true,
				});
			}
			return textResponse("unexpected", 404);
		});
		const bridge = createWebBridge();
		let caught: unknown;
		try {
			await bridge.listWorkspaces();
		} catch (error) {
			caught = error;
		}
		expect(errorCode(caught)).toBe("gateway_down");
		expect(errorSentence(caught)).toBe("the gateway is down");
		expect(errorSentence(caught)).not.toContain("Cloudflare");
		expect(bridge.gateways.read().gateways[0]?.state).toBe("offline");

		failing = false;
		await bridge.gateways.switch("web");
		expect(bridge.gateways.read().gateways[0]?.state).toBe("connected");
	});

	it("turns a 200 HTML body into gateway down instead of invalid JSON", async () => {
		installFetch(
			() =>
				new Response(htmlError, {
					status: 200,
					headers: { "content-type": "text/html" },
				}),
		);
		const bridge = createWebBridge();
		let caught: unknown;
		try {
			await bridge.listWorkspaces();
		} catch (error) {
			caught = error;
		}
		expect(errorCode(caught)).toBe("gateway_down");
		expect(errorSentence(caught)).toBe("the gateway is down");
		expect(bridge.gateways.read().gateways[0]?.state).toBe("offline");
	});
});

describe("web link opening", () => {
	it("opens http links in a new tab and refuses other schemes", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const bridge = createWebBridge();
		await bridge.openUrl("https://example.com/docs");
		expect(open).toHaveBeenCalledWith(
			"https://example.com/docs",
			"_blank",
			"noopener,noreferrer",
		);
		await expect(bridge.openUrl("javascript:alert(1)")).rejects.toThrow(
			"url must be http or https",
		);
		await expect(bridge.openUrl("file:///etc/passwd")).rejects.toThrow(
			"url must be http or https",
		);
		expect(open).toHaveBeenCalledTimes(1);
	});
});
