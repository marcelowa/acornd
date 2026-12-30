import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPreviewBridge } from "../bridgePreview";

beforeEach(() => {
	vi.resetModules();
	window.history.replaceState({}, "", "/");
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

afterEach(() => {
	window.history.replaceState({}, "", "/");
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

describe("desktopBridge host selection", () => {
	it("uses an injected test bridge first", async () => {
		const injected = createPreviewBridge();
		window.__ACORND_TEST_BRIDGE__ = injected;
		window.history.replaceState({}, "", "/?preview=1");
		const module = await import("../bridge");
		const bridge = module.desktopBridge();
		expect(bridge.kind).toBe(injected.kind);
		expect(bridge.layoutMode()).toBe(injected.layoutMode());
		expect(bridge.gateways).toBe(injected.gateways);
	});

	it("replaces the cached bridge when a new test bridge is injected", async () => {
		const first = createPreviewBridge({ layout: "wide" });
		window.__ACORND_TEST_BRIDGE__ = first;
		const module = await import("../bridge");
		expect(module.desktopBridge().layoutMode()).toBe("wide");

		const second = createPreviewBridge({ layout: "compact" });
		window.__ACORND_TEST_BRIDGE__ = second;
		const bridge = module.desktopBridge();
		expect(bridge).not.toBe(first);
		expect(bridge.layoutMode()).toBe("compact");
		expect(bridge.gateways).toBe(second.gateways);
	});

	it("uses the Tauri bridge when the Tauri runtime is present", async () => {
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: {},
		});
		const module = await import("../bridge");
		expect(module.desktopBridge().kind).toBe("tauri");
	});

	it("uses the preview bridge when ?preview=1 is set", async () => {
		window.history.replaceState({}, "", "/?preview=1");
		const module = await import("../bridge");
		const bridge = module.desktopBridge();
		expect(bridge.kind).toBe("preview");
	});

	it("uses the web bridge for a gateway-served browser without preview", async () => {
		const module = await import("../bridge");
		const bridge = module.desktopBridge();
		expect(bridge.kind).toBe("web");
		await expect(bridge.capabilities()).resolves.toMatchObject({
			host: "web",
			multiGateway: false,
			secureStore: "cookie",
		});
	});
});
