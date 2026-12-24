import { afterEach, describe, expect, it } from "vitest";
import { createFakeGatewayConfig, initFakeGateway } from "../../tests/journeys/fake-gateway";
import { errorCode, errorStatus } from "../bridgeContract";
import { defaultHostCapabilities, defaultInputCapabilities } from "../capabilities";

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	Reflect.deleteProperty(window, "__ACORND_TEST_GATEWAY__");
});

describe("fake gateway session and account parity", () => {
	it("offers the same session, password, verify, device and sign-out methods as the preview bridge", async () => {
		initFakeGateway(createFakeGatewayConfig({ kind: "preview" }));
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		await expect(
			bridge.signInPassword("ada@example.com", "a long password"),
		).resolves.toMatchObject({ signedIn: true, verified: true, email: "ada@example.com" });
		await expect(bridge.verifySession("a long password")).resolves.toMatchObject({
			verified: true,
		});
		const devices = await bridge.listSessions();
		expect(devices.devices[0]).toMatchObject({
			id: "dev-this",
			client: "desktop",
			current: true,
		});
		await expect(bridge.revokeSession("dev-other")).resolves.toMatchObject({
			devices: [{ id: "dev-this" }],
		});
		await expect(bridge.changePassword("another long password")).resolves.toMatchObject({
			signedIn: true,
		});
		await expect(bridge.signOutAll()).resolves.toMatchObject({ signedIn: false });
		await expect(bridge.signInToken("install-token")).resolves.toMatchObject({
			signedIn: true,
		});
	});

	it("offers the same passkey ceremonies and account list as the preview bridge", async () => {
		initFakeGateway(createFakeGatewayConfig({ kind: "preview" }));
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		await expect(bridge.passkeysAvailable()).resolves.toBe(true);
		await expect(bridge.signInPasskey()).resolves.toMatchObject({ signedIn: true });
		await expect(bridge.verifySessionPasskey()).resolves.toMatchObject({ verified: true });
		await expect(bridge.redeemLinkPasskey("ABCDEFGH23456789")).resolves.toMatchObject({
			signedIn: true,
		});
		const listed = await bridge.listPasskeys();
		expect(listed.passkeys[0]).toMatchObject({ id: "pk-laptop", name: "Laptop" });
		const added = await bridge.addPasskey("Phone");
		const addedId = added.passkeys.find((passkey) => passkey.name === "Phone")?.id;
		expect(addedId).toBeDefined();
		if (addedId === undefined) return;
		await expect(bridge.renamePasskey(addedId, "Travel phone")).resolves.toMatchObject({
			passkeys: expect.arrayContaining([
				expect.objectContaining({ id: addedId, name: "Travel phone" }),
			]),
		});
		await expect(bridge.removePasskey(addedId)).resolves.toMatchObject({
			passkeys: expect.not.arrayContaining([expect.objectContaining({ id: addedId })]),
		});
		const tauri = createFakeGatewayConfig({ kind: "tauri" });
		expect(tauri.session.passkeysAvailable).toBe(false);
		const forced = createFakeGatewayConfig({
			kind: "tauri",
			session: { passkeysAvailable: true },
		});
		expect(forced.session.passkeysAvailable).toBe(true);
	});

	it("simulates stale step-up, wrong sign-in, common password refusals and normalized claim codes", async () => {
		initFakeGateway(
			createFakeGatewayConfig({
				kind: "web",
				session: {
					signedIn: true,
					stepUpRequired: true,
					errors: { signInPassword: "that email address and password do not match" },
				},
			}),
		);
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		const denied = await bridge
			.addPerson({ email: "ana@example.com" })
			.catch((caught) => caught);
		expect(errorCode(denied)).toBe("step_up_required");
		expect(errorStatus(denied)).toBe(403);
		await expect(bridge.verifySession("right password")).resolves.toMatchObject({
			verified: true,
		});
		await expect(bridge.addPerson({ email: "ana@example.com" })).resolves.toMatchObject({
			url: expect.stringContaining("/invite#"),
		});
		await expect(bridge.changePassword("password1234")).rejects.toThrow("common-password list");
		await expect(
			bridge.signInPassword("ada@example.com", "long enough password"),
		).rejects.toThrow("do not match");
		const claiming = createFakeGatewayConfig({ kind: "web", session: { setup: true } });
		initFakeGateway(claiming);
		await expect(
			window.__ACORND_TEST_BRIDGE__?.claimGateway(
				"https://coding.example.ts.net",
				"k7qm 2xpd",
				"ada@example.com",
				"Ada",
				"a long enough password",
			),
		).resolves.toMatchObject({ email: "ada@example.com" });
	});
});

describe("fake gateway host overrides", () => {
	it("defaults to desktop capabilities and wide layout", () => {
		const config = createFakeGatewayConfig();
		expect(config.capabilities).toEqual(defaultHostCapabilities("desktop"));
		expect(config.inputCapabilities).toEqual(defaultInputCapabilities("desktop"));
		expect(config.layout).toBe("wide");
	});

	it("accepts a host shorthand and a layout override", () => {
		const config = createFakeGatewayConfig({ host: "mobile", layout: "compact" });
		expect(config.capabilities).toEqual(defaultHostCapabilities("mobile"));
		expect(config.inputCapabilities).toEqual(defaultInputCapabilities("mobile"));
		expect(config.layout).toBe("compact");
	});

	it("accepts a partial capability record", () => {
		const config = createFakeGatewayConfig({
			capabilities: { host: "web", multiGateway: true, shortcuts: true },
			layout: "wide",
		});
		expect(config.capabilities).toEqual({
			...defaultHostCapabilities("web"),
			multiGateway: true,
			shortcuts: true,
		});
		expect(config.layout).toBe("wide");
	});

	it("accepts input capability overrides independently from layout", () => {
		const config = createFakeGatewayConfig({
			capabilities: { host: "desktop" },
			layout: "wide",
			inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		});
		expect(config.inputCapabilities).toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(config.layout).toBe("wide");
	});
});
