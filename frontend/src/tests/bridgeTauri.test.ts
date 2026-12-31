import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorCode, errorSentence, errorStatus, type LifecycleEvent } from "../bridge";
import { createTauriBridge, normalizeGatewayStore } from "../bridgeTauri";

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauriMocks.listen }));

beforeEach(() => {
	tauriMocks.invoke.mockReset();
	tauriMocks.listen.mockReset();
});

describe("normalizeGatewayStore", () => {
	it("normalizes camelCase gateway views and null activeId", () => {
		const store = normalizeGatewayStore({
			activeId: null,
			gateways: [
				{
					id: "coding",
					name: "coding",
					address: "https://coding.example.ts.net",
					state: "connected",
					email: "marcelo@waisman.dev",
				},
				{
					id: "home",
					name: "",
					address: "http://home.example.ts.net:7777",
					state: "saved",
					email: "",
				},
				{
					id: "coding",
					name: "duplicate",
					address: "https://other.example.ts.net",
					state: "offline",
				},
			],
		});
		expect(store.activeId).toBe("");
		expect(store.gateways).toHaveLength(2);
		expect(store.gateways[0]).toEqual({
			id: "coding",
			name: "coding",
			address: "https://coding.example.ts.net",
			state: "connected",
			email: "marcelo@waisman.dev",
		});
		expect(store.gateways[1]).toEqual({
			id: "home",
			name: "home",
			address: "http://home.example.ts.net:7777",
			state: "saved",
		});
	});

	it("keeps a valid activeId and maps unknown states to saved", () => {
		const store = normalizeGatewayStore({
			activeId: "home",
			gateways: [
				{
					id: "home",
					name: "home",
					address: "https://home.example.ts.net",
					state: "unexpected",
				},
			],
		});
		expect(store.activeId).toBe("home");
		expect(store.gateways[0]?.state).toBe("saved");
		expect(normalizeGatewayStore(null)).toEqual({ gateways: [], activeId: "" });
		expect(
			normalizeGatewayStore({
				activeId: "missing",
				gateways: [
					{
						id: "home",
						name: "home",
						address: "https://home.example",
						state: "connected",
					},
				],
			}).activeId,
		).toBe("");
	});
});

describe("Tauri host contract", () => {
	it("invokes platform_capabilities and normalizes the record", async () => {
		tauriMocks.invoke.mockResolvedValue({
			host: "desktop",
			nativeWindows: true,
			multiGateway: true,
			shortcuts: true,
			tray: true,
			nativeFilePicker: true,
			shareSheet: false,
			push: false,
			backgroundStreams: true,
			secureStore: "secret-service",
		});
		const bridge = createTauriBridge();
		await expect(bridge.capabilities()).resolves.toEqual({
			host: "desktop",
			nativeWindows: true,
			multiGateway: true,
			shortcuts: true,
			tray: true,
			nativeFilePicker: true,
			shareSheet: false,
			push: false,
			backgroundStreams: true,
			secureStore: "secret-service",
		});
		expect(tauriMocks.invoke.mock.calls.map((call) => call[0])).toEqual([
			"platform_capabilities",
		]);
		expect(tauriMocks.invoke.mock.calls[0]?.[1]).toBeUndefined();

		tauriMocks.invoke.mockResolvedValue({
			host: "mobile",
			multiGateway: false,
			nativeWindows: "no",
			secureStore: "device",
		});
		await expect(bridge.capabilities()).resolves.toEqual({
			host: "mobile",
			nativeWindows: false,
			multiGateway: false,
			shortcuts: false,
			tray: false,
			nativeFilePicker: true,
			shareSheet: true,
			push: false,
			backgroundStreams: false,
			secureStore: "keychain",
		});
	});

	it("accepts mobile capabilities with android-keystore and keychain", async () => {
		const android = {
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
		tauriMocks.invoke.mockResolvedValue(android);
		const bridge = createTauriBridge();
		await expect(bridge.capabilities()).resolves.toEqual(android);
		tauriMocks.invoke.mockResolvedValue({ ...android, secureStore: "keychain" });
		await expect(bridge.capabilities()).resolves.toEqual({
			...android,
			secureStore: "keychain",
		});
	});

	it("reports wide layout with a no-op layout subscription", () => {
		const bridge = createTauriBridge();
		const handler = vi.fn();
		expect(bridge.layoutMode()).toBe("wide");
		const unsubscribe = bridge.onLayoutChange(handler);
		unsubscribe();
		expect(handler).not.toHaveBeenCalled();
		expect(tauriMocks.invoke).not.toHaveBeenCalled();
	});

	it("reports mobile input defaults and switches to compact layout after capabilities resolve", async () => {
		tauriMocks.invoke.mockResolvedValue({
			host: "mobile",
			multiGateway: true,
			shortcuts: false,
		});
		const bridge = createTauriBridge();
		const seen: string[] = [];
		const off = bridge.onLayoutChange((mode) => seen.push(mode));
		await bridge.capabilities();
		expect(bridge.layoutMode()).toBe("compact");
		expect(seen).toEqual(["compact"]);
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		off();
	});

	it("invokes subscribe_lifecycle then listens on lifecycle-event", async () => {
		tauriMocks.invoke.mockResolvedValue(undefined);
		const unlisten = vi.fn();
		let emit: ((payload: unknown) => void) | undefined;
		tauriMocks.listen.mockImplementation(
			async (_event: string, callback: (item: { payload: unknown }) => void) => {
				emit = (payload) => callback({ payload });
				return unlisten;
			},
		);
		const bridge = createTauriBridge();
		const handler = vi.fn();
		const stop = await bridge.onLifecycle(handler);

		expect(tauriMocks.invoke.mock.calls.map((call) => call[0])).toEqual([
			"subscribe_lifecycle",
		]);
		expect(tauriMocks.invoke.mock.calls[0]?.[1]).toBeUndefined();
		expect(tauriMocks.listen.mock.calls[0]?.[0]).toBe("lifecycle-event");
		const invokeOrder = tauriMocks.invoke.mock.invocationCallOrder[0];
		const listenOrder = tauriMocks.listen.mock.invocationCallOrder[0];
		expect(invokeOrder).toBeDefined();
		expect(listenOrder).toBeDefined();
		expect(invokeOrder ?? 0).toBeLessThan(listenOrder ?? 0);

		const events: LifecycleEvent[] = [
			{ kind: "foreground" },
			{ kind: "background" },
			{ kind: "resume" },
			{ kind: "network", online: false },
			{ kind: "deep-link", url: "acornd://open/c/acornd/1" },
		];
		for (const event of events) emit?.(event);
		emit?.({ kind: "network" });
		emit?.({ kind: "unknown" });
		expect(handler.mock.calls.map((call) => call[0])).toEqual(events);

		stop();
		expect(unlisten).toHaveBeenCalledTimes(1);
	});
});

describe("Tauri release and session commands", () => {
	it("invokes the release commands and parses their answers", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "update_releases") {
				return {
					releases: [
						{
							tag: "v1.0.0",
							name: "v1.0.0",
							notes: "notes",
							publishedAt: "2026-12-14T09:00:00Z",
							prerelease: false,
							downloadSize: 1,
							workerSize: 1,
							relation: "newer",
						},
					],
				};
			}
			if (command === "update_release") {
				return { tag: "v1.0.0", name: "v1.0.0", relation: "newer" };
			}
			if (command === "update_notes") return { notes: { "v1.0.0": "notes" } };
			if (command === "sign_out") {
				return { setup: false, owner: "owner@example.com", email: "", signedIn: false };
			}
			return undefined;
		});
		const bridge = createTauriBridge();
		await expect(bridge.updateReleases(true, 5)).resolves.toMatchObject([
			{ tag: "v1.0.0", prerelease: false },
		]);
		await expect(bridge.updateRelease("v1.0.0")).resolves.toMatchObject({ tag: "v1.0.0" });
		await expect(bridge.updateNotes(["v1.0.0"])).resolves.toEqual({ "v1.0.0": "notes" });
		await expect(bridge.signOut()).resolves.toEqual({
			setup: false,
			email: "",
			signedIn: false,
			verified: false,
		});
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["update_releases", { includePrerelease: true, limit: 5 }],
			["update_release", { tag: "v1.0.0" }],
			["update_notes", { tags: ["v1.0.0"] }],
			["sign_out", undefined],
		]);
	});

	it("rejects an invalid release answer", async () => {
		tauriMocks.invoke.mockResolvedValue({});
		const bridge = createTauriBridge();
		await expect(bridge.updateRelease("v1")).rejects.toThrow("invalid release");
	});
});

describe("Tauri mobile bundle, uploads, notifications and back", () => {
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

	it("downloads the bundle through the webview and shares it on mobile", async () => {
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
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "platform_capabilities") return mobile;
			if (command === "download_workspace_support") return { kind: "shared" };
			return undefined;
		});
		const bridge = createTauriBridge();
		await bridge.capabilities();
		await expect(bridge.downloadWorkspaceSupport("team one")).resolves.toEqual({
			kind: "shared",
		});
		const fetchCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(fetchCall[0]).toBe("/api/workspaces/team%20one/support/bundle");
		expect(fetchCall[1]).toMatchObject({ method: "GET", credentials: "include" });
		const shareCall = tauriMocks.invoke.mock.calls.find(
			(call) => call[0] === "download_workspace_support",
		);
		expect(shareCall?.[1]).toEqual({
			workspace: "team one",
			filename: "acornd-support-team-20260101-000000.tar.gz",
			bytes: [1, 2, 3],
		});
		vi.unstubAllGlobals();
	});

	it("keeps the desktop bundle command and path receipt", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "platform_capabilities") return { host: "desktop" };
			if (command === "download_workspace_support") {
				return { path: "/home/marcelo/Downloads/acornd-support-personal.tar.gz" };
			}
			return undefined;
		});
		const bridge = createTauriBridge();
		await bridge.capabilities();
		await expect(bridge.downloadWorkspaceSupport("personal")).resolves.toEqual({
			path: "/home/marcelo/Downloads/acornd-support-personal.tar.gz",
		});
		const call = tauriMocks.invoke.mock.calls.find(
			(item) => item[0] === "download_workspace_support",
		);
		expect(call?.[1]).toEqual({ workspace: "personal" });
	});

	it("streams mobile uploads as multipart without upload_attachment", async () => {
		const fetchMock = vi.fn(async () => {
			return new Response(
				JSON.stringify({ id: "att-1", name: "photo.png", size: 4, mime: "image/png" }),
				{ status: 201, headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "platform_capabilities") return mobile;
			throw new Error(`unexpected command ${command}`);
		});
		const bridge = createTauriBridge();
		await bridge.capabilities();
		const file = new File([new Uint8Array([1, 2, 3, 4])], "photo.png", {
			type: "image/png",
		});
		await expect(bridge.uploadAttachmentFile("personal", file)).resolves.toEqual({
			id: "att-1",
			name: "photo.png",
			size: 4,
			mime: "image/png",
		});
		expect(tauriMocks.invoke.mock.calls.some((call) => call[0] === "upload_attachment")).toBe(
			false,
		);
		const fetchCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(fetchCall[0]).toBe("/api/workspaces/personal/attachments");
		expect(fetchCall[1]).toMatchObject({ method: "POST", credentials: "include" });
		expect(fetchCall[1].body instanceof FormData).toBe(true);
		vi.unstubAllGlobals();
	});

	it("keeps desktop uploads on upload_attachment", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "platform_capabilities") return { host: "desktop" };
			if (command === "upload_attachment") {
				return { id: "att-1", name: "note.txt", size: 5, mime: "text/plain" };
			}
			return undefined;
		});
		const bridge = createTauriBridge();
		await bridge.capabilities();
		const file = new File(["hello"], "note.txt", { type: "text/plain" });
		await expect(bridge.uploadAttachmentFile("personal", file)).resolves.toMatchObject({
			id: "att-1",
		});
		const call = tauriMocks.invoke.mock.calls.find((item) => item[0] === "upload_attachment");
		expect(call?.[1]).toMatchObject({
			workspace: "personal",
			name: "note.txt",
			mime: "text/plain",
			bytes: [104, 101, 108, 108, 111],
		});
	});

	it("requests notification permission first and tolerates refusal", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "plugin:notification|is_permission_granted") return true;
			return undefined;
		});
		const bridge = createTauriBridge();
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
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "plugin:notification|is_permission_granted") return null;
			if (command === "plugin:notification|request_permission") return "denied";
			throw new Error("should not notify");
		});
		await bridge.notifyRunFinished({
			workspace: "personal",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
			outcome: "failed",
		});
		expect(tauriMocks.invoke.mock.calls.map((call) => call[0])).toEqual([
			"plugin:notification|is_permission_granted",
			"plugin:notification|request_permission",
		]);
	});

	it("sends the secret-needed notice with the conversation title and nothing else", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "plugin:notification|is_permission_granted") return true;
			return undefined;
		});
		const bridge = createTauriBridge();
		await bridge.notifySecretNeeded({
			workspace: "personal",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
		});
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["plugin:notification|is_permission_granted", undefined],
			[
				"notify_secret_needed",
				{
					workspace: "personal",
					conversation: "c1",
					sessionTitle: "Refactor the SSE hub",
				},
			],
		]);

		tauriMocks.invoke.mockReset();
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "plugin:notification|is_permission_granted") return false;
			throw new Error("should not notify");
		});
		await bridge.notifySecretNeeded({
			workspace: "personal",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
		});
		expect(tauriMocks.invoke.mock.calls).toHaveLength(1);
	});

	it("listens for native back events", async () => {
		const unlisteners: Array<ReturnType<typeof vi.fn>> = [];
		const callbacks: Array<() => void> = [];
		tauriMocks.listen.mockImplementation(
			async (_event: string, callback: (item: { payload: unknown }) => void) => {
				const unlisten = vi.fn();
				unlisteners.push(unlisten);
				callbacks.push(() => callback({ payload: undefined }));
				return unlisten;
			},
		);
		const bridge = createTauriBridge();
		const handler = vi.fn();
		const stop = await bridge.onBack(handler);
		for (const callback of callbacks) callback();
		expect(handler).toHaveBeenCalledTimes(2);
		stop();
		for (const unlisten of unlisteners) expect(unlisten).toHaveBeenCalledTimes(1);
	});
});

describe("Tauri session, account, device and link commands", () => {
	const session = {
		setup: false,
		email: "ada@example.com",
		signedIn: true,
		verified: true,
	};
	const devices = {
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
	};

	it("invokes every bridge command with its own argument names", async () => {
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			switch (command) {
				case "sign_in_password":
				case "sign_in_token":
				case "verify_session":
				case "change_password":
				case "redeem_link":
					return session;
				case "session_devices":
				case "revoke_session":
					return devices;
				case "sign_out_all":
					return { ...session, signedIn: false, email: "" };
				case "create_invite_link":
					return {
						people: [],
						url: "/invite#ABCDEFGH23456789",
						code: "ABCD-EFGH-2345-6789",
						expires: "2026-12-24T12:00:00Z",
					};
				case "create_reset_link":
					return {
						people: [],
						url: "/reset#JKMNPRSTUVWXYZ23",
						code: "JKMN-PRST-UVWX-YZ23",
						expires: "2026-12-24T12:00:00Z",
					};
				case "revoke_person_sessions":
					return { people: [] };
				default:
					throw new Error(`unexpected command ${command}`);
			}
		});
		const bridge = createTauriBridge();
		await expect(bridge.signInPassword("ada@example.com", "a long password")).resolves.toEqual(
			session,
		);
		await expect(bridge.signInToken("install-token")).resolves.toEqual(session);
		await expect(bridge.signIn("install-token")).resolves.toEqual(session);
		await expect(bridge.verifySession("a long password")).resolves.toEqual(session);
		await expect(bridge.listSessions()).resolves.toEqual(devices);
		await expect(bridge.revokeSession("dev-2")).resolves.toEqual(devices);
		await expect(bridge.signOutAll()).resolves.toMatchObject({ signedIn: false });
		await expect(bridge.changePassword("a new long password")).resolves.toEqual(session);
		await expect(bridge.redeemLink("ABCD", "a fresh long password")).resolves.toEqual(session);
		await expect(bridge.createInviteLink("ana@example.com")).resolves.toMatchObject({
			code: "ABCD-EFGH-2345-6789",
		});
		await expect(bridge.createResetLink("ana@example.com")).resolves.toMatchObject({
			code: "JKMN-PRST-UVWX-YZ23",
		});
		await expect(bridge.revokePersonSessions("ana@example.com")).resolves.toEqual({
			people: [],
		});

		expect(tauriMocks.invoke.mock.calls).toEqual([
			["sign_in_password", { email: "ada@example.com", password: "a long password" }],
			["sign_in_token", { secret: "install-token" }],
			["sign_in_token", { secret: "install-token" }],
			["verify_session", { password: "a long password" }],
			["session_devices", undefined],
			["revoke_session", { id: "dev-2" }],
			["sign_out_all", undefined],
			["change_password", { password: "a new long password" }],
			["redeem_link", { token: "ABCD", password: "a fresh long password" }],
			["create_invite_link", { email: "ana@example.com" }],
			["create_reset_link", { email: "ana@example.com" }],
			["revoke_person_sessions", { email: "ana@example.com" }],
		]);
	});

	it("turns the core JSON step-up envelope into a structured error with code and status", async () => {
		tauriMocks.invoke.mockRejectedValue(
			'{"error":"step_up_required","status":403,"message":"confirm your password to continue"}',
		);
		const bridge = createTauriBridge();
		let caught: unknown;
		try {
			await bridge.changePassword("a new long password");
		} catch (error) {
			caught = error;
		}
		expect(errorCode(caught)).toBe("step_up_required");
		expect(errorStatus(caught)).toBe(403);
		expect(errorSentence(caught)).toBe("confirm your password to continue");
	});

	it("keeps a plain sentence error unchanged", async () => {
		tauriMocks.invoke.mockRejectedValue("gateway: no saved session token in the keychain");
		const bridge = createTauriBridge();
		let caught: unknown;
		try {
			await bridge.signOutAll();
		} catch (error) {
			caught = error;
		}
		expect(caught).toBe("gateway: no saved session token in the keychain");
		expect(errorCode(caught)).toBeUndefined();
		expect(errorStatus(caught)).toBeUndefined();
	});

	it("reports passkeys unavailable on desktop and keeps password login first-class", async () => {
		const bridge = createTauriBridge();
		await expect(bridge.passkeysAvailable()).resolves.toBe(false);
		await expect(bridge.signInPasskey()).rejects.toThrow(
			"passkeys are not available in the desktop app",
		);
		await expect(bridge.verifySessionPasskey()).rejects.toThrow(
			"passkeys are not available in the desktop app",
		);
		await expect(bridge.listPasskeys()).rejects.toThrow(
			"passkeys are not available in the desktop app",
		);
		expect(tauriMocks.invoke).not.toHaveBeenCalled();
	});
});

describe("Tauri gateway connect commands", () => {
	const info = {
		id: "lab",
		name: "Lab",
		address: "https://lab.example.ts.net",
		email: "ada@example.com",
		setup: false,
	};

	it("connects with email and password through connect_gateway_password", async () => {
		tauriMocks.invoke.mockResolvedValue(info);
		const bridge = createTauriBridge();
		await expect(
			bridge.gateways.add({
				name: "Lab",
				address: "https://lab.example.ts.net",
				token: "",
				email: " ada@example.com ",
				password: "a long enough password",
			}),
		).resolves.toEqual({ ok: true, id: "lab" });
		expect(tauriMocks.invoke).toHaveBeenCalledWith("connect_gateway_password", {
			address: "https://lab.example.ts.net",
			email: "ada@example.com",
			password: "a long enough password",
			label: "Lab",
		});
		expect(bridge.gateways.read()).toEqual({
			activeId: "lab",
			gateways: [
				{
					id: "lab",
					name: "Lab",
					address: "https://lab.example.ts.net",
					state: "connected",
					email: "ada@example.com",
				},
			],
		});
	});

	it("keeps token and setup code connect through connect_gateway", async () => {
		tauriMocks.invoke.mockResolvedValue(info);
		const bridge = createTauriBridge();
		await expect(
			bridge.gateways.add({
				name: "",
				address: "https://lab.example.ts.net",
				token: " install-token ",
			}),
		).resolves.toEqual({ ok: true, id: "lab" });
		expect(tauriMocks.invoke).toHaveBeenCalledWith("connect_gateway", {
			address: "https://lab.example.ts.net",
			token: "install-token",
			label: null,
		});
	});

	it("returns a password refusal as a connect error without saving", async () => {
		tauriMocks.invoke.mockRejectedValue("that email address and password do not match");
		const bridge = createTauriBridge();
		await expect(
			bridge.gateways.add({
				name: "Lab",
				address: "https://lab.example.ts.net",
				token: "",
				email: "ada@example.com",
				password: "wrong long password",
			}),
		).resolves.toEqual({
			ok: false,
			error: "that email address and password do not match",
		});
		expect(bridge.gateways.read()).toEqual({ activeId: "", gateways: [] });
	});
});

describe("Tauri desktop passkey handoff commands", () => {
	const start = {
		id: "handoff-1",
		url: "https://lab.example.ts.net/desktop/connect#handoff-1",
		expiresAt: "2026-12-23T12:05:00Z",
	};
	const gateway = {
		id: "lab",
		name: "Lab",
		address: "https://lab.example.ts.net",
		email: "ada@example.com",
		setup: false,
	};

	it("starts the handoff, opens the system browser, polls and stores the connected gateway", async () => {
		tauriMocks.invoke
			.mockResolvedValueOnce(start)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({
				status: "pending",
				expiresAt: "2026-12-23T12:05:00Z",
			})
			.mockResolvedValueOnce({ status: "connected", gateway });
		const bridge = createTauriBridge();
		await expect(
			bridge.gateways.passkeyBegin({
				name: " Lab ",
				address: " https://lab.example.ts.net ",
			}),
		).resolves.toEqual(start);
		expect(tauriMocks.invoke).toHaveBeenNthCalledWith(1, "passkey_handoff_begin", {
			address: "https://lab.example.ts.net",
			label: "Lab",
		});
		expect(tauriMocks.invoke).toHaveBeenNthCalledWith(2, "open_url", { url: start.url });

		await expect(bridge.gateways.passkeyPoll("handoff-1")).resolves.toEqual({
			status: "pending",
			expiresAt: "2026-12-23T12:05:00Z",
		});
		expect(tauriMocks.invoke).toHaveBeenNthCalledWith(3, "passkey_handoff_poll", {
			id: "handoff-1",
		});
		await expect(bridge.gateways.passkeyPoll("handoff-1")).resolves.toEqual({
			status: "connected",
			gateway,
		});
		expect(bridge.gateways.read()).toEqual({
			activeId: "lab",
			gateways: [
				{
					id: "lab",
					name: "Lab",
					address: "https://lab.example.ts.net",
					state: "connected",
					email: "ada@example.com",
				},
			],
		});
		await bridge.gateways.passkeyCancel("handoff-1");
		expect(tauriMocks.invoke).toHaveBeenLastCalledWith("passkey_handoff_cancel", {
			id: "handoff-1",
		});
	});

	it("cancels a started handoff when the browser cannot open and returns poll errors", async () => {
		tauriMocks.invoke
			.mockResolvedValueOnce(start)
			.mockRejectedValueOnce("opening links: no browser")
			.mockResolvedValueOnce(undefined);
		const bridge = createTauriBridge();
		await expect(
			bridge.gateways.passkeyBegin({ name: "", address: "https://lab.example.ts.net" }),
		).rejects.toThrow("opening links: no browser");
		expect(tauriMocks.invoke).toHaveBeenNthCalledWith(2, "open_url", { url: start.url });
		expect(tauriMocks.invoke).toHaveBeenNthCalledWith(3, "passkey_handoff_cancel", {
			id: "handoff-1",
		});

		tauriMocks.invoke.mockReset();
		tauriMocks.invoke
			.mockResolvedValueOnce({ status: "cancelled" })
			.mockRejectedValueOnce(
				"this desktop sign-in expired or was cancelled: start again from the desktop app",
			);
		await expect(bridge.gateways.passkeyPoll("handoff-1")).resolves.toEqual({
			status: "cancelled",
		});
		await expect(bridge.gateways.passkeyPoll("handoff-1")).rejects.toThrow("start again");

		tauriMocks.invoke.mockReset();
		tauriMocks.invoke.mockResolvedValueOnce({ status: "unknown" });
		await expect(bridge.gateways.passkeyPoll("handoff-1")).rejects.toThrow(
			"invalid desktop sign-in response",
		);
		tauriMocks.invoke.mockReset();
		tauriMocks.invoke.mockResolvedValueOnce({ id: "bad", url: "ftp://wrong", expiresAt: "x" });
		await expect(
			bridge.gateways.passkeyBegin({ name: "", address: "https://lab.example.ts.net" }),
		).rejects.toThrow("invalid desktop sign-in response");
	});

	it("keeps the desktop approval methods for the browser page unavailable in Tauri", async () => {
		const bridge = createTauriBridge();
		await expect(bridge.desktopHandoffInfo("request")).rejects.toThrow(
			"runs in the gateway browser page",
		);
		await expect(bridge.desktopHandoffDecision("request", "approve")).rejects.toThrow(
			"runs in the gateway browser page",
		);
	});
});

describe("Tauri link opening", () => {
	it("opens only http links through the native browser command", async () => {
		tauriMocks.invoke.mockResolvedValue(undefined);
		const bridge = createTauriBridge();
		await bridge.openUrl("https://example.com/docs");
		expect(tauriMocks.invoke).toHaveBeenCalledWith("open_url", {
			url: "https://example.com/docs",
		});
		tauriMocks.invoke.mockClear();
		await expect(bridge.openUrl("javascript:alert(1)")).rejects.toThrow(
			"url must be http or https",
		);
		await expect(bridge.openUrl("file:///etc/passwd")).rejects.toThrow(
			"url must be http or https",
		);
		expect(tauriMocks.invoke).not.toHaveBeenCalled();
	});
});

describe("Tauri gateway down", () => {
	it("maps down errors and marks the active gateway offline while other gateways stay saved", async () => {
		let restored = false;
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "gateways_state") {
				return {
					activeId: "coding",
					gateways: [
						{
							id: "coding",
							name: "coding",
							address: "https://coding.example.ts.net",
							state: restored ? "connected" : "saved",
							email: "ada@example.com",
						},
						{
							id: "home",
							name: "home",
							address: "http://home.example.ts.net:7777",
							state: "saved",
						},
					],
				};
			}
			if (command === "restore_gateway") {
				restored = true;
				return {
					id: "coding",
					name: "coding",
					address: "https://coding.example.ts.net",
					email: "ada@example.com",
					setup: false,
				};
			}
			if (command === "load_workspace") throw "the gateway is down";
			if (command === "list_workspaces") throw "gateway request failed: connection refused";
			return undefined;
		});
		tauriMocks.listen.mockResolvedValue(() => {});
		const bridge = createTauriBridge();
		await bridge.initialize();
		expect(bridge.gateways.read().gateways.find((item) => item.id === "coding")?.state).toBe(
			"connected",
		);

		await expect(bridge.loadWorkspace("personal")).rejects.toMatchObject({
			code: "gateway_down",
			message: "the gateway is down",
		});
		const store = bridge.gateways.read();
		expect(store.gateways.find((item) => item.id === "coding")?.state).toBe("offline");
		expect(store.gateways.find((item) => item.id === "home")?.state).toBe("saved");

		await expect(bridge.listWorkspaces()).rejects.toMatchObject({
			code: "gateway_down",
			message: "the gateway is down",
		});
	});
});
