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
