import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppBridge } from "../bridge";

async function freshSetup() {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { MobileGatewaySetup } = await import("../views/MobileGatewaySetup");
	return MobileGatewaySetup;
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

function installAddGateway(add: AppBridge["gateways"]["add"]): void {
	window.__ACORND_TEST_BRIDGE__ = {
		gateways: { add },
	} as unknown as AppBridge;
}

describe("mobile gateway setup page", () => {
	it("validates the https gateway address before saving", async () => {
		const Setup = await freshSetup();
		const add = vi.fn();
		installAddGateway(add);
		const user = userEvent.setup();
		render(<Setup />);
		expect(screen.getByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(screen.queryByLabelText(/token/i)).not.toBeInTheDocument();

		await user.type(screen.getByTestId("mobile-gateway-address"), "http://home.example.ts.net");
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"Gateway address must use https://",
		);
		expect(add).not.toHaveBeenCalled();

		await user.clear(screen.getByTestId("mobile-gateway-address"));
		await user.type(
			screen.getByTestId("mobile-gateway-address"),
			"https://home.example.ts.net/",
		);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		await waitFor(() =>
			expect(add).toHaveBeenCalledWith({
				name: "",
				address: "https://home.example.ts.net",
				token: "",
			}),
		);
	});

	it("shows the native save error and keeps the form usable", async () => {
		const Setup = await freshSetup();
		const add = vi.fn(async () => ({
			ok: false as const,
			error: "gateway address: no route",
		}));
		installAddGateway(add);
		const user = userEvent.setup();
		render(<Setup />);
		await user.type(
			screen.getByTestId("mobile-gateway-address"),
			"https://home.example.ts.net",
		);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"gateway address: no route",
		);
		expect(screen.getByTestId("mobile-gateway-submit")).not.toBeDisabled();
	});
});
