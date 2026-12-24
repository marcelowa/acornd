import { afterEach, describe, expect, it, vi } from "vitest";
import type { LifecycleEvent } from "../bridge";
import { createPreviewBridge } from "../bridgePreview";
import { defaultHostCapabilities, defaultInputCapabilities } from "../capabilities";

afterEach(() => {
	window.history.replaceState({}, "", "/");
});

describe("preview bridge host contract", () => {
	it("defaults to desktop capabilities and wide layout", async () => {
		const bridge = createPreviewBridge();
		await expect(bridge.capabilities()).resolves.toEqual(defaultHostCapabilities("desktop"));
		expect(bridge.layoutMode()).toBe("wide");
	});

	it("accepts capability and layout overrides", async () => {
		const bridge = createPreviewBridge({
			capabilities: { host: "web", multiGateway: true },
			layout: "compact",
		});
		await expect(bridge.capabilities()).resolves.toEqual({
			...defaultHostCapabilities("web"),
			multiGateway: true,
		});
		expect(bridge.layoutMode()).toBe("compact");
	});

	it("reads host and layout overrides from the preview URL", async () => {
		window.history.replaceState({}, "", "/?host=mobile&layout=compact");
		const bridge = createPreviewBridge();
		await expect(bridge.capabilities()).resolves.toEqual(defaultHostCapabilities("mobile"));
		expect(bridge.layoutMode()).toBe("compact");

		const explicit = createPreviewBridge({
			capabilities: { host: "desktop" },
			layout: "wide",
		});
		expect((await explicit.capabilities()).host).toBe("desktop");
		expect(explicit.layoutMode()).toBe("wide");
	});

	it("exposes host input defaults and accepts input overrides", async () => {
		let bridge = createPreviewBridge();
		await expect(bridge.inputCapabilities()).resolves.toEqual(
			defaultInputCapabilities("desktop"),
		);
		bridge = createPreviewBridge({
			capabilities: { host: "mobile" },
			inputCapabilities: { touch: false, hover: true, pointer: "fine" },
		});
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
		window.history.replaceState({}, "", "/?input=touch");
		bridge = createPreviewBridge();
		await expect(bridge.inputCapabilities()).resolves.toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		const seen: string[] = [];
		const off = bridge.onInputCapabilitiesChange((input) => seen.push(input.pointer));
		bridge.setInputCapabilities({ touch: false, hover: true, pointer: "fine" });
		bridge.setInputCapabilities({ pointer: "coarse" });
		off();
		bridge.setInputCapabilities({ touch: true, hover: true, pointer: "fine" });
		expect(seen).toEqual(["fine", "coarse"]);
	});

	it("notifies layout listeners when the layout changes and stops after unsubscribe", () => {
		const bridge = createPreviewBridge({ layout: "wide" });
		const seen: string[] = [];
		const unsubscribe = bridge.onLayoutChange((mode) => seen.push(mode));

		bridge.setLayout("wide");
		bridge.setLayout("compact");
		expect(seen).toEqual(["compact"]);
		expect(bridge.layoutMode()).toBe("compact");

		unsubscribe();
		bridge.setLayout("wide");
		expect(seen).toEqual(["compact"]);
		expect(bridge.layoutMode()).toBe("wide");
	});

	it("delivers simulated lifecycle events until unsubscribed", async () => {
		const bridge = createPreviewBridge();
		const handler = vi.fn();
		const unsubscribe = await bridge.onLifecycle(handler);
		const events: LifecycleEvent[] = [
			{ kind: "foreground" },
			{ kind: "background" },
			{ kind: "resume" },
			{ kind: "network", online: false },
			{ kind: "network", online: true },
			{ kind: "deep-link", url: "acornd://open/w/acornd" },
		];
		for (const event of events) bridge.emitLifecycle(event);
		expect(handler.mock.calls.map((call) => call[0])).toEqual(events);

		unsubscribe();
		bridge.emitLifecycle({ kind: "foreground" });
		expect(handler).toHaveBeenCalledTimes(events.length);
		const back = vi.fn();
		const stopBack = await bridge.onBack(back);
		bridge.emitBack();
		expect(back).toHaveBeenCalledTimes(1);
		stopBack();
		bridge.emitBack();
		expect(back).toHaveBeenCalledTimes(1);
	});
});

describe("preview bridge releases", () => {
	it("filters pre-releases, reads one tag and notes for tags", async () => {
		const bridge = createPreviewBridge();
		const production = await bridge.updateReleases(false);
		expect(production.every((release) => !release.prerelease)).toBe(true);
		const all = await bridge.updateReleases(true, 2);
		expect(all).toHaveLength(2);
		expect(all[0]?.prerelease).toBe(true);
		await expect(bridge.updateReleases(false, 20)).resolves.toHaveLength(3);
		await expect(bridge.updateRelease("v0.14.2")).resolves.toMatchObject({
			tag: "v0.14.2",
			relation: "running",
		});
		await expect(bridge.updateRelease("v9.9.9")).rejects.toThrow("not found");
		await expect(bridge.updateNotes(["v0.14.4", "missing"])).resolves.toEqual({
			"v0.14.4": expect.stringContaining("Faster transcript paging"),
		});
	});
});

describe("preview bridge session and account parity", () => {
	it("signs in by password or token, verifies, lists and revokes devices, signs out all and changes password", async () => {
		const bridge = createPreviewBridge();
		await expect(
			bridge.signInPassword("ada@example.com", "a long password"),
		).resolves.toMatchObject({ signedIn: true, verified: true, email: "ada@example.com" });
		const listed = await bridge.listSessions();
		expect(listed.devices[0]).toMatchObject({
			id: "dev-desktop",
			client: "desktop",
			current: true,
		});
		expect(listed.devices[0]).toHaveProperty("label");
		expect(listed.devices[0]).toHaveProperty("created");
		expect(listed.devices[0]).toHaveProperty("last_seen");
		expect(listed.devices[0]).toHaveProperty("expires_at");
		await expect(bridge.verifySession("wrong")).rejects.toThrow("not right");
		await expect(bridge.verifySession("a long password")).resolves.toMatchObject({
			verified: true,
		});
		const afterOther = await bridge.revokeSession("dev-phone");
		expect(afterOther.devices.map((device) => device.id)).toEqual(["dev-desktop"]);
		await expect(bridge.changePassword("another long password")).resolves.toMatchObject({
			signedIn: true,
		});
		const afterCurrent = await bridge.revokeSession("dev-desktop");
		expect(afterCurrent.devices).toEqual([]);
		await expect(bridge.probeGateway("https://example.ts.net")).resolves.toMatchObject({
			signedIn: false,
		});

		await expect(bridge.signInToken("install-token")).resolves.toMatchObject({
			signedIn: true,
			verified: true,
		});
		await expect(bridge.signIn("install-token")).resolves.toMatchObject({ signedIn: true });
		await expect(bridge.signOutAll()).resolves.toMatchObject({
			signedIn: false,
			verified: false,
		});
		await expect(bridge.listSessions()).resolves.toEqual({ devices: [] });
	});

	it("connects a gateway with email and password and refuses a wrong password", async () => {
		const bridge = createPreviewBridge({ passkeysAvailable: false });
		await expect(
			bridge.gateways.add({
				name: "Lab",
				address: "https://lab.example.ts.net",
				token: "",
				email: "ada@example.com",
				password: "a long enough password",
			}),
		).resolves.toEqual({ ok: true, id: "lab" });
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
	});

	it("rejects an empty email or short password like the gateway", async () => {
		const bridge = createPreviewBridge();
		await expect(bridge.signInPassword("", "a long password")).rejects.toThrow(
			"is not an email address",
		);
		await expect(bridge.signInPassword("ada@example.com", "short")).rejects.toThrow(
			"at least 12",
		);
		await expect(bridge.changePassword("short")).rejects.toThrow("at least 12");
	});
});

describe("preview bridge desktop handoff parity", () => {
	it("starts a browser handoff, connects the gateway on the first poll, and cancels pending work", async () => {
		window.localStorage.clear();
		const bridge = createPreviewBridge({ layout: "wide" });
		const started = await bridge.gateways.passkeyBegin({
			name: "Lab",
			address: "https://lab.example.ts.net",
		});
		expect(started).toEqual({
			id: "preview-handoff",
			url: "https://lab.example.ts.net/desktop/connect#preview-handoff",
			expiresAt: "2026-12-23T12:05:00Z",
		});
		const connected = await bridge.gateways.passkeyPoll(started.id);
		expect(connected).toMatchObject({
			status: "connected",
			gateway: {
				id: "lab",
				name: "Lab",
				address: "https://lab.example.ts.net",
				email: "marcelo@waisman.dev",
			},
		});
		expect(bridge.gateways.read().activeId).toBe("lab");
		expect(bridge.gateways.read().gateways.find((gateway) => gateway.id === "lab")?.state).toBe(
			"connected",
		);

		const second = await bridge.gateways
			.passkeyBegin({
				name: "",
				address: "unreachable.example",
			})
			.catch((caught: unknown) => caught);
		expect(second).toBeInstanceOf(Error);
		const pending = await bridge.gateways.passkeyBegin({
			name: "Home",
			address: "home.example.ts.net",
		});
		expect(pending.url).toBe("http://home.example.ts.net/desktop/connect#preview-handoff");
		await bridge.gateways.passkeyCancel(pending.id);
		await expect(bridge.gateways.passkeyPoll(pending.id)).rejects.toThrow(
			"no desktop sign-in is waiting",
		);
		await expect(bridge.gateways.passkeyBegin({ name: "", address: " " })).rejects.toThrow(
			"Address is required",
		);
	});

	it("answers browser approval info and decision with pending, approved and cancelled states", async () => {
		const bridge = createPreviewBridge();
		await expect(bridge.desktopHandoffInfo("")).rejects.toThrow("missing its request");
		await expect(bridge.desktopHandoffInfo("request-1")).resolves.toMatchObject({
			label: "Desktop app",
			status: "pending",
		});
		await expect(bridge.desktopHandoffDecision("", "approve")).rejects.toThrow(
			"missing its request",
		);
		await expect(bridge.desktopHandoffDecision("request-1", "approve")).resolves.toEqual({
			status: "approved",
		});
		await expect(bridge.desktopHandoffDecision("request-1", "cancel")).rejects.toThrow(
			"expired or was cancelled",
		);
		const cancelledBridge = createPreviewBridge();
		await expect(
			cancelledBridge.desktopHandoffDecision("request-2", "cancel"),
		).resolves.toEqual({
			status: "cancelled",
		});
		await expect(cancelledBridge.desktopHandoffInfo("request-2")).resolves.toMatchObject({
			status: "cancelled",
		});
	});
});

describe("preview bridge passkey parity", () => {
	it("runs passkey login, verify, claim, redeem and account management", async () => {
		const bridge = createPreviewBridge();
		await expect(bridge.passkeysAvailable()).resolves.toBe(true);
		await expect(bridge.signInPasskey()).resolves.toMatchObject({
			signedIn: true,
			verified: true,
			email: "marcelo@waisman.dev",
		});
		await expect(bridge.verifySessionPasskey()).resolves.toMatchObject({ verified: true });
		await expect(
			bridge.claimGatewayPasskey(
				"https://console.example.ts.net",
				"K7QM-2XPD",
				"ada@example.com",
				"Ada",
			),
		).resolves.toMatchObject({
			address: "https://console.example.ts.net",
			email: "ada@example.com",
			name: "Ada",
		});
		await expect(bridge.redeemLinkPasskey("ABCDEFGH23456789")).resolves.toMatchObject({
			signedIn: true,
			verified: true,
		});
		await expect(bridge.listPasskeys()).resolves.toMatchObject({
			passkeys: [expect.objectContaining({ id: "pk-laptop", name: "Laptop" })],
		});
		const added = await bridge.addPasskey("Phone");
		expect(added.passkeys).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "Phone" })]),
		);
		const newId = added.passkeys.find((passkey) => passkey.name === "Phone")?.id;
		expect(newId).toBeDefined();
		if (newId === undefined) return;
		await expect(bridge.renamePasskey(newId, "Travel phone")).resolves.toMatchObject({
			passkeys: expect.arrayContaining([
				expect.objectContaining({ id: newId, name: "Travel phone" }),
			]),
		});
		await expect(bridge.removePasskey(newId)).resolves.toMatchObject({
			passkeys: expect.not.arrayContaining([expect.objectContaining({ id: newId })]),
		});
		await expect(bridge.removePasskey("missing")).rejects.toThrow("not on this account");
		await expect(bridge.redeemLinkPasskey("TOKEN", { password: "short" })).rejects.toThrow(
			"at least 12",
		);
	});

	it("hides and refuses passkey ceremonies when the host disables them", async () => {
		const bridge = createPreviewBridge({ passkeysAvailable: false });
		await expect(bridge.passkeysAvailable()).resolves.toBe(false);
		await expect(bridge.signInPasskey()).rejects.toThrow("not available");
		await expect(bridge.addPasskey()).rejects.toThrow("not available");
	});
});
