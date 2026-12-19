import { describe, expect, it } from "vitest";
import { normalizeGatewayOrigin } from "../mobileGateway";
import {
	isTauriAssetLocation,
	selectBridgeKind,
	shouldShowMobileSetup,
	shouldUseMobileGatewayBridge,
} from "../tauriHost";

describe("mobile gateway origin validation", () => {
	it("keeps only a plain https origin", () => {
		const cases: Array<[string, string]> = [
			["https://coding.example.ts.net", "https://coding.example.ts.net"],
			["  https://coding.example.ts.net/  ", "https://coding.example.ts.net"],
			["https://coding.example.ts.net:8443", "https://coding.example.ts.net:8443"],
			["https://coding.example.ts.net:443/", "https://coding.example.ts.net"],
		];
		for (const [input, origin] of cases) {
			expect(normalizeGatewayOrigin(input), input).toEqual({ ok: true, origin });
		}
	});

	it("refuses non-https, paths, queries, fragments and credentials", () => {
		const cases: Array<[string, string]> = [
			["", "Gateway address is required"],
			["coding.example.ts.net", "Gateway address must start with https://"],
			["http://coding.example.ts.net", "Gateway address must use https://"],
			["https://coding.example.ts.net/api", "Gateway address must not include a path"],
			[
				"https://coding.example.ts.net/?x=1",
				"Gateway address must not include a query or fragment",
			],
			[
				"https://coding.example.ts.net/#x",
				"Gateway address must not include a query or fragment",
			],
			[
				"https://user:pass@coding.example.ts.net",
				"Gateway address must not include a username or password",
			],
		];
		for (const [input, error] of cases) {
			expect(normalizeGatewayOrigin(input), input).toEqual({ ok: false, error });
		}
	});
});

describe("Tauri mobile boot selection", () => {
	it("recognizes tauri local asset locations", () => {
		expect(isTauriAssetLocation({ protocol: "tauri:", hostname: "localhost" })).toBe(true);
		expect(isTauriAssetLocation({ protocol: "http:", hostname: "tauri.localhost" })).toBe(true);
		expect(
			isTauriAssetLocation({ protocol: "https:", hostname: "coding.example.ts.net" }),
		).toBe(false);
		expect(isTauriAssetLocation({ protocol: "http:", hostname: "127.0.0.1" })).toBe(false);
	});

	it("sends the mobile asset page to setup and the remote origin to the web+native bridge", () => {
		expect(shouldShowMobileSetup({ tauri: true, mobile: true, asset: true })).toBe(true);
		expect(shouldUseMobileGatewayBridge({ tauri: true, mobile: true, asset: true })).toBe(
			false,
		);
		expect(shouldShowMobileSetup({ tauri: true, mobile: true, asset: false })).toBe(false);
		expect(shouldUseMobileGatewayBridge({ tauri: true, mobile: true, asset: false })).toBe(
			true,
		);
		expect(shouldShowMobileSetup({ tauri: true, mobile: false, asset: true })).toBe(false);
		expect(shouldUseMobileGatewayBridge({ tauri: true, mobile: false, asset: true })).toBe(
			false,
		);
	});

	it("keeps desktop on the Tauri bridge and browser on the web bridge", () => {
		expect(selectBridgeKind({ tauri: true, mobile: false, asset: true, preview: false })).toBe(
			"tauri",
		);
		expect(selectBridgeKind({ tauri: true, mobile: false, asset: false, preview: false })).toBe(
			"tauri",
		);
		expect(selectBridgeKind({ tauri: true, mobile: true, asset: true, preview: false })).toBe(
			"tauri",
		);
		expect(selectBridgeKind({ tauri: true, mobile: true, asset: false, preview: false })).toBe(
			"web",
		);
		expect(
			selectBridgeKind({ tauri: false, mobile: false, asset: false, preview: false }),
		).toBe("web");
		expect(selectBridgeKind({ tauri: false, mobile: false, asset: false, preview: true })).toBe(
			"preview",
		);
	});
});
