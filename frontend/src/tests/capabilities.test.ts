import { describe, expect, it } from "vitest";
import type { HostCapabilities, LifecycleEvent, SecureStore } from "../bridge";
import {
	defaultHostCapabilities,
	defaultInputCapabilities,
	inputCapabilitiesFromMedia,
	normalizeHostCapabilities,
	normalizeInputCapabilities,
	normalizeLayoutMode,
	normalizeLifecycleEvent,
} from "../capabilities";

describe("host capabilities", () => {
	it("provides complete defaults for every host", () => {
		expect(defaultHostCapabilities("desktop")).toEqual({
			host: "desktop",
			nativeWindows: true,
			multiGateway: true,
			shortcuts: true,
			tray: true,
			nativeFilePicker: true,
			shareSheet: false,
			push: false,
			backgroundStreams: true,
			secureStore: "keychain",
		});
		expect(defaultHostCapabilities("mobile")).toEqual({
			host: "mobile",
			nativeWindows: false,
			multiGateway: true,
			shortcuts: false,
			tray: false,
			nativeFilePicker: true,
			shareSheet: true,
			push: false,
			backgroundStreams: false,
			secureStore: "keychain",
		});
		expect(defaultHostCapabilities("web")).toEqual({
			host: "web",
			nativeWindows: false,
			multiGateway: false,
			shortcuts: false,
			tray: false,
			nativeFilePicker: false,
			shareSheet: false,
			push: false,
			backgroundStreams: false,
			secureStore: "cookie",
		});
	});

	it("accepts both mobile secure stores and all mobile flags from the shell", () => {
		const android: HostCapabilities = {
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
		const ios: HostCapabilities = { ...android, secureStore: "keychain" };
		expect(normalizeHostCapabilities(android)).toEqual(android);
		expect(normalizeHostCapabilities(ios)).toEqual(ios);
	});

	it("keeps a complete valid record unchanged", () => {
		const cases: HostCapabilities[] = [
			{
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
			},
			{
				host: "mobile",
				nativeWindows: false,
				multiGateway: true,
				shortcuts: false,
				tray: false,
				nativeFilePicker: true,
				shareSheet: true,
				push: true,
				backgroundStreams: false,
				secureStore: "android-keystore",
			},
			{
				host: "web",
				nativeWindows: false,
				multiGateway: false,
				shortcuts: false,
				tray: false,
				nativeFilePicker: false,
				shareSheet: false,
				push: false,
				backgroundStreams: false,
				secureStore: "cookie",
			},
		];
		for (const capabilities of cases) {
			expect(normalizeHostCapabilities(capabilities)).toEqual(capabilities);
		}
	});

	it("accepts every secure store name", () => {
		const stores: SecureStore[] = [
			"keychain",
			"credential-manager",
			"secret-service",
			"android-keystore",
			"cookie",
		];
		for (const secureStore of stores) {
			expect(
				normalizeHostCapabilities({
					...defaultHostCapabilities("desktop"),
					secureStore,
				}).secureStore,
			).toBe(secureStore);
		}
	});

	it("fills missing and invalid fields from the host defaults", () => {
		expect(
			normalizeHostCapabilities({
				host: "web",
				multiGateway: true,
				nativeWindows: "yes",
				secureStore: "floppy",
			}),
		).toEqual({
			...defaultHostCapabilities("web"),
			multiGateway: true,
		});
		expect(normalizeHostCapabilities({ host: "unknown", tray: true })).toEqual({
			...defaultHostCapabilities("desktop"),
			tray: true,
		});
		expect(normalizeHostCapabilities(null)).toEqual(defaultHostCapabilities("desktop"));
		expect(normalizeHostCapabilities("mobile")).toEqual(defaultHostCapabilities("desktop"));
	});

	it("normalizes layout modes and rejects unknown values", () => {
		expect(normalizeLayoutMode("wide")).toBe("wide");
		expect(normalizeLayoutMode("compact")).toBe("compact");
		expect(normalizeLayoutMode("narrow")).toBeNull();
		expect(normalizeLayoutMode(null)).toBeNull();
	});
});

describe("input capabilities", () => {
	it("provides per-host defaults", () => {
		expect(defaultInputCapabilities("desktop")).toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
		expect(defaultInputCapabilities("mobile")).toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(defaultInputCapabilities("web")).toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
	});

	it("normalizes partial records against the fallback", () => {
		const mobile = defaultInputCapabilities("mobile");
		expect(normalizeInputCapabilities({ touch: false }, mobile)).toEqual({
			touch: false,
			hover: false,
			pointer: "coarse",
		});
		expect(normalizeInputCapabilities({ pointer: "fine", hover: true })).toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
		expect(normalizeInputCapabilities({ pointer: "pen", hover: "yes" }, mobile)).toEqual(
			mobile,
		);
		expect(normalizeInputCapabilities(null)).toEqual(defaultInputCapabilities("desktop"));
	});

	it("derives browser input from pointer and hover media features", () => {
		const make = (matching: string[]) => (query: string) => matching.includes(query);
		expect(
			inputCapabilitiesFromMedia(
				make(["(pointer: fine)", "(any-pointer: fine)", "(hover: hover)"]),
			),
		).toEqual({ touch: false, hover: true, pointer: "fine" });
		expect(
			inputCapabilitiesFromMedia(
				make(["(pointer: coarse)", "(any-pointer: coarse)", "(hover: none)"]),
			),
		).toEqual({ touch: true, hover: false, pointer: "coarse" });
		expect(
			inputCapabilitiesFromMedia(
				make(["(pointer: fine)", "(any-pointer: coarse)", "(hover: hover)"]),
			),
		).toEqual({ touch: true, hover: true, pointer: "fine" });
	});
});

describe("lifecycle events", () => {
	it("normalizes every event shape", () => {
		const cases: Array<[unknown, LifecycleEvent]> = [
			[{ kind: "foreground" }, { kind: "foreground" }],
			[{ kind: "background" }, { kind: "background" }],
			[{ kind: "resume" }, { kind: "resume" }],
			[
				{ kind: "network", online: false },
				{ kind: "network", online: false },
			],
			[
				{ kind: "network", online: true },
				{ kind: "network", online: true },
			],
			[
				{ kind: "deep-link", url: "acornd://open/c/acornd/1" },
				{ kind: "deep-link", url: "acornd://open/c/acornd/1" },
			],
		];
		for (const [raw, expected] of cases) {
			expect(normalizeLifecycleEvent(raw)).toEqual(expected);
		}
	});

	it("ignores malformed events", () => {
		expect(normalizeLifecycleEvent(null)).toBeNull();
		expect(normalizeLifecycleEvent({ kind: "unknown" })).toBeNull();
		expect(normalizeLifecycleEvent({ kind: "network" })).toBeNull();
		expect(normalizeLifecycleEvent({ kind: "network", online: "yes" })).toBeNull();
		expect(normalizeLifecycleEvent({ kind: "deep-link" })).toBeNull();
		expect(normalizeLifecycleEvent({ kind: "deep-link", url: "" })).toBeNull();
	});
});
