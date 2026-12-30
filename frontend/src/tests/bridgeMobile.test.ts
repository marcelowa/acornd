import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleEvent } from "../bridge";
import { createMobileBridge } from "../bridgeMobile";

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauriMocks.listen }));

const mobile = {
	host: "mobile",
	nativeWindows: false,
	multiGateway: true,
	shortcuts: false,
	tray: false,
	nativeFilePicker: true,
	shareSheet: true,
	push: false,
	backgroundStreams: false,
	secureStore: "android-keystore",
};

beforeEach(() => {
	tauriMocks.invoke.mockReset();
	tauriMocks.listen.mockReset();
});

afterEach(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(window, "isSecureContext");
	Reflect.deleteProperty(navigator, "credentials");
});

describe("Tauri mobile gateway bridge", () => {
	it("uses the web bridge with native mobile capabilities and no gateway commands", async () => {
		tauriMocks.invoke.mockResolvedValue(mobile);
		const bridge = createMobileBridge();
		expect(bridge.kind).toBe("web");
		expect(bridge.layoutMode()).toBe("compact");
		await expect(bridge.capabilities()).resolves.toEqual(mobile);
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(tauriMocks.invoke.mock.calls.map((call) => call[0])).toEqual([
			"platform_capabilities",
		]);
	});

	it("saves a validated https origin and rejects other addresses before invoking", async () => {
		tauriMocks.invoke.mockResolvedValue("https://home.example.ts.net");
		const bridge = createMobileBridge();
		await expect(
			bridge.gateways.add({
				name: "",
				address: "http://home.example.ts.net",
				token: "",
			}),
		).resolves.toEqual({ ok: false, error: "Gateway address must use https://" });
		expect(tauriMocks.invoke).not.toHaveBeenCalled();

		await expect(
			bridge.gateways.add({
				name: "",
				address: "https://home.example.ts.net/",
				token: "",
			}),
		).resolves.toEqual({ ok: true, id: "web" });
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["mobile_gateway_set", { address: "https://home.example.ts.net" }],
		]);
	});

	it("keeps the saved mobile gateway on sign-out and 401", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const method = init?.method ?? "GET";
			const headers = { "content-type": "application/json" };
			if (url === "/api/session" && method === "DELETE") {
				return new Response(
					JSON.stringify({
						setup: false,
						owner: "ada@example.com",
						email: "",
						signedIn: false,
					}),
					{ status: 200, headers },
				);
			}
			if (url === "/api/workspaces" && method === "GET") {
				return new Response("this browser's session has expired: sign in again", {
					status: 401,
					headers: { "content-type": "text/plain" },
				});
			}
			return new Response("unexpected", { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);
		tauriMocks.invoke.mockResolvedValue(undefined);
		const bridge = createMobileBridge();
		const lost = vi.fn();
		const stop = await bridge.onSessionLost(lost);

		await expect(bridge.signOut()).resolves.toMatchObject({ signedIn: false });
		await expect(bridge.listWorkspaces()).rejects.toThrow("session has expired");
		expect(lost).toHaveBeenCalledTimes(1);
		expect(
			tauriMocks.invoke.mock.calls.filter(([command]) =>
				String(command).startsWith("mobile_gateway_"),
			),
		).toEqual([]);

		// The page cannot forget it either: the app's own list does that (ADR 0048).
		await bridge.gateways.forget("web");
		expect(tauriMocks.invoke.mock.calls).toEqual([]);
		stop();
	});

	it("shows the app's gateway list and the name it saved for this gateway", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			return command === "mobile_gateway_current" ? "Home lab" : undefined;
		});
		const bridge = createMobileBridge();
		expect(bridge.gateways.openList).toBeUndefined();
		await bridge.initialize();
		expect(bridge.gateways.read().gateways[0]?.name).toBe("Home lab");
		tauriMocks.invoke.mockClear();
		await bridge.gateways.openList?.();
		expect(tauriMocks.invoke.mock.calls).toEqual([["mobile_gateway_choose", undefined]]);
	});

	it("keeps the host as the name of an unnamed gateway", async () => {
		tauriMocks.invoke.mockResolvedValue("");
		const bridge = createMobileBridge();
		await bridge.initialize();
		expect(bridge.gateways.read().gateways[0]?.name).toBe(window.location.hostname);
		expect(bridge.gateways.openList).toBeDefined();
	});

	it("keeps its own Gateways screen on an app from before the list", async () => {
		tauriMocks.invoke.mockRejectedValue("Command mobile_gateway_current not found");
		const bridge = createMobileBridge();
		await expect(bridge.initialize()).resolves.toBeUndefined();
		expect(bridge.gateways.openList).toBeUndefined();
		expect(bridge.gateways.read().gateways[0]?.name).toBe(window.location.hostname);
	});

	it("uses native lifecycle, back, notification and link commands", async () => {
		const unlisten = vi.fn();
		tauriMocks.listen.mockImplementation(
			async (_event: string, callback: (item: { payload: unknown }) => void) => {
				emit = (payload) => callback({ payload });
				return unlisten;
			},
		);
		tauriMocks.invoke.mockResolvedValue(undefined);
		const bridge = createMobileBridge();
		let emit: ((payload: unknown) => void) | undefined;
		const lifecycle: LifecycleEvent[] = [];
		const stopLifecycle = await bridge.onLifecycle((event) => lifecycle.push(event));
		expect(tauriMocks.invoke.mock.calls[0]).toEqual(["subscribe_lifecycle", undefined]);
		expect(tauriMocks.listen.mock.calls[0]?.[0]).toBe("lifecycle-event");
		emit?.({ kind: "background" });
		emit?.({ kind: "network", online: true });
		expect(lifecycle).toEqual([{ kind: "background" }, { kind: "network", online: true }]);
		stopLifecycle();
		expect(unlisten).toHaveBeenCalledTimes(1);

		tauriMocks.listen.mockClear();
		const back = vi.fn();
		const stopBack = await bridge.onBack(back);
		expect(tauriMocks.listen.mock.calls.map((call) => call[0])).toEqual([
			"back",
			"navigation-back",
		]);
		stopBack();

		tauriMocks.invoke.mockReset();
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "plugin:notification|is_permission_granted") return true;
			return undefined;
		});
		await bridge.notifyRunFinished({
			workspace: "personal",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
			outcome: "finished",
			durationSeconds: 182.4,
		});
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["plugin:notification|is_permission_granted", undefined],
			[
				"notify_run_finished",
				{
					workspace: "personal",
					conversation: "c1",
					sessionTitle: "Refactor the SSE hub",
					outcome: "finished",
					durationSeconds: 182,
				},
			],
		]);

		tauriMocks.invoke.mockReset();
		tauriMocks.invoke.mockResolvedValue(undefined);
		await bridge.openUrl("https://example.com/login");
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["open_url", { url: "https://example.com/login" }],
		]);

		tauriMocks.invoke.mockClear();
		await bridge.openUrl("https:example.com");
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["open_url", { url: "https://example.com/" }],
		]);

		tauriMocks.invoke.mockClear();
		await expect(bridge.openUrl("javascript:alert(1)")).rejects.toThrow(
			"url must be http or https",
		);
		await expect(bridge.openUrl("file:///etc/passwd")).rejects.toThrow(
			"url must be http or https",
		);
		expect(tauriMocks.invoke).not.toHaveBeenCalled();
	});

	it("shares a support bundle fetched with cookies through the native command", async () => {
		const fetchMock = vi.fn(async () => {
			return new Response(new Uint8Array([1, 2, 3]), {
				status: 200,
				headers: {
					"content-disposition":
						'attachment; filename="acornd-support-team-20260101-000000.tar.gz"',
				},
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		tauriMocks.invoke.mockResolvedValue({ kind: "shared" });
		const bridge = createMobileBridge();
		await expect(bridge.downloadWorkspaceSupport("team one")).resolves.toEqual({
			kind: "shared",
		});
		const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(call[0]).toBe("/api/workspaces/team%20one/support/bundle");
		expect(call[1]).toMatchObject({ method: "GET", credentials: "include" });
		expect(tauriMocks.invoke.mock.calls).toEqual([
			[
				"download_workspace_support",
				{
					workspace: "team one",
					filename: "acornd-support-team-20260101-000000.tar.gz",
					bytes: [1, 2, 3],
				},
			],
		]);
	});
});

describe("mobile webview password login", () => {
	it("posts client mobile for password and token login and keeps cookies on same-origin fetch", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : {};
			expect(url === "/api/session" || url === "/api/session/token").toBe(true);
			expect(body).toMatchObject({ client: "mobile" });
			return new Response(
				JSON.stringify({
					setup: false,
					email: "ada@example.com",
					signedIn: true,
					verified: true,
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		const bridge = createMobileBridge();
		await expect(
			bridge.signInPassword("ada@example.com", "a long password"),
		).resolves.toMatchObject({ signedIn: true, email: "ada@example.com" });
		await expect(bridge.signInToken("install-token")).resolves.toMatchObject({
			signedIn: true,
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const first = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(first[1]).toMatchObject({ method: "POST", credentials: "include" });
		expect(JSON.parse(String(first[1].body))).toMatchObject({
			email: "ada@example.com",
			password: "a long password",
			client: "mobile",
		});
		const second = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
		expect(JSON.parse(String(second[1].body))).toEqual({
			secret: "install-token",
			client: "mobile",
		});
	});
});

describe("mobile webview passkey login", () => {
	it("reports passkeys unavailable on iOS because WKWebView needs associated domains", async () => {
		Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
		vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
		Object.defineProperty(navigator, "credentials", {
			configurable: true,
			value: { create: vi.fn(), get: vi.fn() },
		});
		tauriMocks.invoke.mockResolvedValue({ ...mobile, secureStore: "keychain" });
		const bridge = createMobileBridge();
		await expect(bridge.passkeysAvailable()).resolves.toBe(false);
	});

	it("posts client mobile for passkey login and link redemption", async () => {
		Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
		tauriMocks.invoke.mockResolvedValue(mobile);
		vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
		const buffer = (value: number) => new Uint8Array([value]).buffer;
		const get = vi.fn(async () => ({
			id: "AQID",
			rawId: new Uint8Array([1, 2, 3]).buffer,
			type: "public-key",
			response: {
				clientDataJSON: buffer(4),
				authenticatorData: buffer(5),
				signature: buffer(6),
				userHandle: buffer(7),
			},
			getClientExtensionResults: () => ({}),
		}));
		const create = vi.fn(async () => ({
			id: "AQID",
			rawId: new Uint8Array([1, 2, 3]).buffer,
			type: "public-key",
			response: {
				clientDataJSON: buffer(4),
				attestationObject: buffer(5),
			},
			getClientExtensionResults: () => ({}),
		}));
		Object.defineProperty(navigator, "credentials", {
			configurable: true,
			value: { create, get },
		});
		const assertionOptions = {
			challenge: "AQID",
			rpId: "console.example.ts.net",
		};
		const creationOptions = {
			challenge: "AQID",
			rp: { name: "acornd", id: "console.example.ts.net" },
			user: { id: "AQID", name: "ada@example.com", displayName: "Ada" },
		};
		const bodies: Record<string, unknown>[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : {};
			if (body !== null && typeof body === "object") {
				bodies.push(body as Record<string, unknown>);
			}
			const json = (value: unknown) =>
				new Response(JSON.stringify(value), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			const session = {
				setup: false,
				email: "ada@example.com",
				signedIn: true,
				verified: true,
			};
			if (url === "/api/session/passkey/begin") {
				return json({ ceremony: "login", publicKey: assertionOptions });
			}
			if (url === "/api/session/passkey/finish") return json(session);
			if (url === "/api/links/redeem/passkey/begin") {
				return json({ publicKey: creationOptions });
			}
			if (url === "/api/links/redeem/passkey/finish") return json(session);
			return new Response("unexpected", { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);
		const bridge = createMobileBridge();
		await expect(bridge.signInPasskey()).resolves.toMatchObject({ signedIn: true });
		await expect(bridge.redeemLinkPasskey("ABCDEFGH23456789")).resolves.toMatchObject({
			signedIn: true,
		});
		expect(bodies).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					ceremony: "login",
					client: "mobile",
				}),
				expect.objectContaining({
					token: "ABCDEFGH23456789",
					client: "mobile",
				}),
			]),
		);
		const loginFinish = bodies.find((body) => body.ceremony === "login");
		expect(loginFinish).toEqual(
			expect.objectContaining({
				client: "mobile",
				credential: expect.objectContaining({ id: "AQID", rawId: "AQID" }),
			}),
		);
	});
});
