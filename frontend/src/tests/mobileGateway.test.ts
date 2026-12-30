import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	forgetSavedGateway,
	gatewayLabel,
	gatewayStartUrl,
	normalizeGatewayOrigin,
	openSavedGateway,
	probeMobileGateway,
	readSavedGateways,
	updateSavedGateway,
} from "../mobileGateway";
import {
	isTauriAssetLocation,
	selectBridgeKind,
	shouldShowMobileSetup,
	shouldUseMobileGatewayBridge,
} from "../tauriHost";

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));

beforeEach(() => {
	tauriMocks.invoke.mockReset();
});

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

describe("mobile gateway reachability probe", () => {
	it("opens the gateway root with a no-cors request", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		try {
			await expect(probeMobileGateway("https://home.example.ts.net", 1000)).resolves.toBe(
				true,
			);
			expect(gatewayStartUrl("https://home.example.ts.net")).toBe(
				"https://home.example.ts.net/",
			);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
			expect(url).toBe("https://home.example.ts.net/");
			expect(init.mode).toBe("no-cors");
			expect(init.cache).toBe("no-store");
			expect(init.signal).toBeInstanceOf(AbortSignal);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("reports an unreachable gateway instead of throwing", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			}),
		);
		try {
			await expect(probeMobileGateway("https://home.example.ts.net", 1000)).resolves.toBe(
				false,
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("rejects an inspected HTML error page without navigating", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response("<!DOCTYPE html><html><body>Cloudflare</body></html>", {
						status: 530,
						headers: { "content-type": "text/html" },
					}),
			),
		);
		try {
			await expect(probeMobileGateway("https://home.example.ts.net", 1000)).resolves.toBe(
				false,
			);
			expect(tauriMocks.invoke).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("asks the native probe for an opaque response and treats a proxy page as down", async () => {
		const opaque = {
			type: "opaque",
			status: 0,
			ok: false,
			headers: new Headers(),
		} as Response;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => opaque),
		);
		try {
			tauriMocks.invoke.mockRejectedValueOnce("the gateway is down");
			await expect(probeMobileGateway("https://home.example.ts.net", 1000)).resolves.toBe(
				false,
			);
			expect(tauriMocks.invoke).toHaveBeenCalledWith("probe_gateway", {
				address: "https://home.example.ts.net",
			});

			tauriMocks.invoke.mockResolvedValueOnce({
				setup: false,
				owner: "",
				email: "",
				signedIn: false,
				verified: false,
			});
			await expect(probeMobileGateway("https://home.example.ts.net", 1000)).resolves.toBe(
				true,
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("times out a hanging gateway and rejects when the caller aborts", async () => {
		vi.useFakeTimers();
		const hanging = vi.fn(
			(_input: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						reject(new DOMException("Aborted", "AbortError"));
					});
				}),
		);
		vi.stubGlobal("fetch", hanging);
		try {
			const timed = probeMobileGateway("https://home.example.ts.net", 50);
			await vi.advanceTimersByTimeAsync(50);
			await expect(timed).resolves.toBe(false);

			const controller = new AbortController();
			const aborted = probeMobileGateway(
				"https://home.example.ts.net",
				5000,
				controller.signal,
			);
			controller.abort();
			await expect(aborted).resolves.toBe(false);
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
});

describe("saved mobile gateways", () => {
	const home = "https://home.example.ts.net";
	const list = { gateways: [{ origin: home, name: "home" }], active: home };

	it("reads the list and tells the app where this page is, without the hash", async () => {
		window.history.replaceState(null, "", "/#gateways");
		tauriMocks.invoke.mockResolvedValueOnce(list);
		await expect(readSavedGateways()).resolves.toEqual(list);
		expect(tauriMocks.invoke).toHaveBeenCalledWith("mobile_gateway_list", {
			home: `${window.location.origin}/`,
		});
		window.history.replaceState(null, "", "/");
	});

	it("propagates a saved-file read error instead of treating it as first run", async () => {
		tauriMocks.invoke.mockRejectedValue("cannot read mobile-gateway.json: permission denied");
		await expect(readSavedGateways()).rejects.toBe(
			"cannot read mobile-gateway.json: permission denied",
		);
	});

	it("rejects an answer that is not a gateway list", async () => {
		for (const answer of [null, home, { gateways: home }, { gateways: [{ origin: 1 }] }]) {
			tauriMocks.invoke.mockResolvedValueOnce(answer);
			await expect(readSavedGateways()).rejects.toThrow("saved gateway list is invalid");
		}
	});

	it("sends open, update and forget to their own commands", async () => {
		tauriMocks.invoke.mockResolvedValue(list);
		await openSavedGateway(home);
		await openSavedGateway(home, "home");
		await updateSavedGateway(home, "https://lab.example.ts.net", "lab");
		await forgetSavedGateway(home);
		expect(tauriMocks.invoke.mock.calls).toEqual([
			["mobile_gateway_set", { address: home, name: "" }],
			["mobile_gateway_set", { address: home, name: "home" }],
			[
				"mobile_gateway_update",
				{ address: home, next: "https://lab.example.ts.net", name: "lab" },
			],
			["mobile_gateway_forget", { address: home }],
		]);
	});

	it("labels a gateway by its name, or its host with the port", () => {
		expect(gatewayLabel({ origin: "https://home.example.ts.net:8443", name: "" })).toBe(
			"home.example.ts.net:8443",
		);
		expect(gatewayLabel({ origin: home, name: "Home" })).toBe("Home");
	});
});
