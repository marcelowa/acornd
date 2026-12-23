import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleEvent } from "../bridge";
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
			owner: "owner@example.com",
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
