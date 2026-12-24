import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewBridgeOptions } from "../bridgePreview";

async function freshApp(options: PreviewBridgeOptions = {}) {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { createPreviewBridge } = await import("../bridgePreview");
	const bridge = createPreviewBridge(options);
	window.__ACORND_TEST_BRIDGE__ = bridge;
	const { App } = await import("../App");
	return { bridge, App };
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/?preview=1&view=settings");
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/");
});

describe("Settings Account and Devices navigation", () => {
	it("opens Account and Devices panes from the wide side navigation", async () => {
		const { App } = await freshApp({ layout: "wide" });
		render(<App />);
		const user = userEvent.setup();
		expect(await screen.findByTestId("settings")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Account" }));
		expect(await screen.findByTestId("account-password-form")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Devices" }));
		expect(await screen.findByTestId("devices-table")).toBeInTheDocument();
		expect(screen.getByText("current")).toBeInTheDocument();
	});

	it("lists Account and Devices in the compact settings list and opens their panes", async () => {
		const { App } = await freshApp({ layout: "compact" });
		render(<App />);
		expect(await screen.findByTestId("settings-pane-account")).toBeInTheDocument();
		expect(screen.getByTestId("settings-pane-devices")).toBeInTheDocument();
		const user = userEvent.setup();
		await user.click(screen.getByTestId("settings-pane-account"));
		expect(await screen.findByTestId("settings-account")).toBeInTheDocument();
		expect(await screen.findByTestId("account-password-form")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Back" }));
		await screen.findByTestId("settings-pane-devices");
		await user.click(screen.getByTestId("settings-pane-devices"));
		expect(await screen.findByTestId("settings-devices")).toBeInTheDocument();
		expect(await screen.findByTestId("devices-table")).toBeInTheDocument();
	});

	it("marks the wide settings screen for touch targets when the input is coarse", async () => {
		const { App } = await freshApp({
			layout: "wide",
			inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		});
		render(<App />);
		const settings = await screen.findByTestId("settings");
		await waitFor(() => expect(settings).toHaveClass("touch-targets"));
	});
});
