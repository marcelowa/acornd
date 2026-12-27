import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPreviewBridge } from "../bridgePreview";
import { defaultHostCapabilities, defaultInputCapabilities } from "../capabilities";
import type { AppBridge } from "../bridgeContract";

function mobileWebBridge(): AppBridge {
	const preview = createPreviewBridge();
	return {
		...preview,
		kind: "web",
		layoutMode: () => "compact",
		async capabilities() {
			return {
				...defaultHostCapabilities("mobile"),
				secureStore: "android-keystore" as const,
			};
		},
		async inputCapabilities() {
			return defaultInputCapabilities("mobile");
		},
		async probeGateway() {
			return {
				setup: false,
				email: "marcelo@waisman.dev",
				signedIn: true,
				verified: true,
			};
		},
		gateways: {
			...preview.gateways,
			async add() {
				return { ok: true, id: "web" };
			},
		},
	};
}

beforeEach(() => {
	vi.resetModules();
	Object.defineProperty(window, "__TAURI_INTERNALS__", {
		configurable: true,
		value: {},
	});
	Object.defineProperty(window, "__ACORND_MOBILE_HOST__", {
		configurable: true,
		value: true,
	});
	window.history.replaceState({}, "", "/gateways");
});

afterEach(() => {
	vi.restoreAllMocks();
	Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
	Reflect.deleteProperty(window, "__ACORND_MOBILE_HOST__");
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/");
});

describe("compact gateway navigation on mobile", () => {
	it("closes the connect sheet without reverting a saved gateway navigation", async () => {
		const bridge = mobileWebBridge();
		window.__ACORND_TEST_BRIDGE__ = bridge;
		const { App } = await import("../App");
		const user = userEvent.setup();
		const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
		render(<App />);

		await user.click(await screen.findByTestId("connect-gateway"));
		expect(screen.getByTestId("gateway-connect-sheet")).toBeInTheDocument();
		expect(back).not.toHaveBeenCalled();

		await user.type(screen.getByLabelText("Gateway address"), "https://home.example.ts.net");
		back.mockClear();
		await user.click(screen.getByTestId("gateway-connect-submit"));
		await waitFor(() =>
			expect(screen.queryByTestId("gateway-connect-sheet")).not.toBeInTheDocument(),
		);
		expect(back).not.toHaveBeenCalled();
	});
});
