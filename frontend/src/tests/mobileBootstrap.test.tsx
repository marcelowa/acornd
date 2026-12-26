import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppBridge } from "../bridge";

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));

async function freshSetup() {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { MobileGatewaySetup } = await import("../views/MobileGatewaySetup");
	return MobileGatewaySetup;
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	tauriMocks.invoke.mockReset();
	tauriMocks.invoke.mockImplementation(async (command: string) => {
		if (command === "mobile_gateway_get") return null;
		if (command === "mobile_gateway_clear") return undefined;
		return undefined;
	});
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function installAddGateway(add: AppBridge["gateways"]["add"]): void {
	window.__ACORND_TEST_BRIDGE__ = {
		gateways: { add },
	} as unknown as AppBridge;
}

function savedGateway(origin: string | null): void {
	tauriMocks.invoke.mockImplementation(async (command: string) => {
		if (command === "mobile_gateway_get") return origin;
		if (command === "mobile_gateway_clear") return undefined;
		return undefined;
	});
}

describe("mobile gateway setup page", () => {
	it("validates the https gateway address before saving", async () => {
		const Setup = await freshSetup();
		const add = vi.fn();
		installAddGateway(add);
		const user = userEvent.setup();
		render(<Setup />);
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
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
		await screen.findByTestId("mobile-gateway-setup");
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

	it("opens a reachable saved gateway after showing loading", async () => {
		const Setup = await freshSetup();
		savedGateway("https://home.example.ts.net");
		let resolveFetch: ((value: Response) => void) | undefined;
		const fetchMock = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);
		vi.stubGlobal("fetch", fetchMock);
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		expect(await screen.findByTestId("mobile-gateway-opening")).toHaveTextContent(
			"Connecting to home.example.ts.net",
		);
		expect(navigate).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledWith(
			"https://home.example.ts.net/",
			expect.objectContaining({ mode: "no-cors", cache: "no-store" }),
		);
		resolveFetch?.(new Response(null, { status: 200 }));
		await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://home.example.ts.net/"));
	});

	it("shows an error with Retry when the saved gateway is unreachable", async () => {
		const Setup = await freshSetup();
		savedGateway("https://home.example.ts.net");
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockResolvedValueOnce(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		expect(await screen.findByTestId("mobile-gateway-unreachable")).toHaveTextContent(
			"Can't reach the gateway",
		);
		expect(screen.getByTestId("mobile-gateway-unreachable-error")).toHaveTextContent(
			"Could not reach https://home.example.ts.net",
		);
		const user = userEvent.setup();
		await user.click(screen.getByTestId("mobile-gateway-retry"));
		expect(await screen.findByTestId("mobile-gateway-opening")).toBeInTheDocument();
		await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://home.example.ts.net/"));
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("lets an unreachable start forget the saved gateway and show setup", async () => {
		const Setup = await freshSetup();
		savedGateway("https://home.example.ts.net");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			}),
		);
		render(<Setup navigate={vi.fn()} />);
		await screen.findByTestId("mobile-gateway-unreachable");
		const user = userEvent.setup();
		await user.click(screen.getByTestId("mobile-gateway-change"));
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(tauriMocks.invoke).toHaveBeenCalledWith("mobile_gateway_clear", undefined);
	});

	it("surfaces and logs a saved gateway read error instead of silently showing first run", async () => {
		const Setup = await freshSetup();
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "mobile_gateway_get") {
				throw new Error(
					"cannot read /data/user/0/dev.acornd.console/files/mobile-gateway.json: expected value",
				);
			}
			return undefined;
		});
		render(<Setup />);
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"Could not read the saved gateway: cannot read /data/user/0/dev.acornd.console/files/mobile-gateway.json: expected value",
		);
		expect(errorLog).toHaveBeenCalledWith(
			"acornd: could not read the saved gateway",
			expect.any(Error),
		);
	});
});

describe("mobile gateway down on cold start", () => {
	it("keeps the local unreachable screen and Change gateway when the native probe refuses", async () => {
		const Setup = await freshSetup();
		const origin = "https://home.example.ts.net";
		tauriMocks.invoke.mockImplementation(async (command: string) => {
			if (command === "mobile_gateway_get") return origin;
			if (command === "mobile_gateway_clear") return undefined;
			if (command === "probe_gateway") throw "the gateway is down";
			return undefined;
		});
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
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		expect(await screen.findByTestId("mobile-gateway-unreachable")).toHaveTextContent(
			"Can't reach the gateway",
		);
		expect(screen.getByTestId("mobile-gateway-unreachable-error")).toHaveTextContent(
			"Could not reach https://home.example.ts.net",
		);
		expect(screen.getByTestId("mobile-gateway-unreachable")).not.toHaveTextContent(
			"Cloudflare",
		);
		expect(navigate).not.toHaveBeenCalled();
		const user = userEvent.setup();
		await user.click(screen.getByTestId("mobile-gateway-change"));
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(tauriMocks.invoke).toHaveBeenCalledWith("mobile_gateway_clear", undefined);
	});
});
