import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedGateways } from "../mobileGateway";

const tauriMocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauriMocks.listen }));

const HOME = "https://home.example.ts.net";
const LAB = "https://lab.example.ts.net";
const nativeEvents = new Map<string, (item: { payload: unknown }) => void>();

async function freshSetup() {
	vi.resetModules();
	const { MobileGatewaySetup } = await import("../views/MobileGatewaySetup");
	return MobileGatewaySetup;
}

function savedList(...origins: string[]): SavedGateways {
	return {
		gateways: origins.map((origin) => ({ origin, name: origin === LAB ? "lab" : "" })),
		active: origins[0] ?? null,
	};
}

/** The app's side of the list commands: what it saved, and what it was asked to change. */
function app(initial: SavedGateways, extra: Record<string, () => unknown> = {}) {
	let list = initial;
	tauriMocks.invoke.mockImplementation(async (command: string, args?: unknown) => {
		const override = extra[command];
		if (override !== undefined) return override();
		const input = (args ?? {}) as { address?: string; next?: string; name?: string };
		if (command === "mobile_gateway_list") return list;
		if (command === "mobile_gateway_update") {
			list = {
				gateways: list.gateways.map((gateway) =>
					gateway.origin === input.address
						? { origin: input.next ?? "", name: input.name ?? "" }
						: gateway,
				),
				active: list.active === input.address ? (input.next ?? null) : list.active,
			};
			return list;
		}
		if (command === "mobile_gateway_forget") {
			const gateways = list.gateways.filter((gateway) => gateway.origin !== input.address);
			list = {
				gateways,
				active: list.active === input.address ? (gateways[0]?.origin ?? null) : list.active,
			};
			return list;
		}
		return input.address;
	});
}

function calls(command: string): unknown[] {
	return tauriMocks.invoke.mock.calls
		.filter(([name]) => name === command)
		.map(([, args]) => args);
}

/** Every origin answers except the ones named as down. */
function network(down: Set<string> = new Set()) {
	const fetchMock = vi.fn(async (url: string) => {
		if (down.has(new URL(url).origin)) throw new TypeError("Failed to fetch");
		return new Response(null, { status: 200 });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const opaque = { type: "opaque", status: 0, ok: false, headers: new Headers() } as Response;

async function pressNativeBack(): Promise<void> {
	await waitFor(() => expect(nativeEvents.has("back")).toBe(true));
	act(() => nativeEvents.get("back")?.({ payload: null }));
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState(null, "", "/");
	nativeEvents.clear();
	tauriMocks.invoke.mockReset();
	app(savedList());
	tauriMocks.listen.mockReset();
	tauriMocks.listen.mockImplementation(
		async (event: string, callback: (item: { payload: unknown }) => void) => {
			nativeEvents.set(event, callback);
			return () => nativeEvents.delete(event);
		},
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("mobile gateway setup page", () => {
	it("validates the https gateway address before saving", async () => {
		const Setup = await freshSetup();
		network();
		const user = userEvent.setup();
		render(<Setup />);
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(screen.queryByLabelText(/token/i)).not.toBeInTheDocument();

		await user.type(screen.getByTestId("mobile-gateway-address"), "http://home.example.ts.net");
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"Gateway address must use https://",
		);
		expect(calls("mobile_gateway_set")).toEqual([]);

		await user.clear(screen.getByTestId("mobile-gateway-address"));
		await user.type(screen.getByTestId("mobile-gateway-address"), `${HOME}/`);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: HOME, name: "" }]),
		);
	});

	it("shows the native save error and keeps the form usable", async () => {
		const Setup = await freshSetup();
		app(savedList(), {
			mobile_gateway_set: () => {
				throw new Error("gateway address: no route");
			},
		});
		network();
		const user = userEvent.setup();
		render(<Setup />);
		await screen.findByTestId("mobile-gateway-setup");
		await user.type(screen.getByTestId("mobile-gateway-address"), HOME);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"gateway address: no route",
		);
		expect(screen.getByTestId("mobile-gateway-submit")).not.toBeDisabled();
	});

	it("probes the first gateway before saving and keeps Retry when it is refused", async () => {
		const Setup = await freshSetup();
		const down = new Set([HOME]);
		const fetchMock = network(down);
		const user = userEvent.setup();
		render(<Setup />);
		await screen.findByTestId("mobile-gateway-setup");
		await user.type(screen.getByTestId("mobile-gateway-address"), HOME);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-unreachable")).toHaveTextContent(
			"Can't reach the gateway",
		);
		expect(screen.getByTestId("mobile-gateway-unreachable-error")).toHaveTextContent(
			`Could not reach ${HOME}`,
		);
		expect(calls("mobile_gateway_set")).toEqual([]);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		down.clear();
		await user.click(screen.getByTestId("mobile-gateway-retry"));
		expect(await screen.findByTestId("mobile-gateway-opening")).toBeInTheDocument();
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: HOME, name: "" }]),
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("lets a refused first gateway change address without saving it", async () => {
		const Setup = await freshSetup();
		network(new Set([HOME]));
		const user = userEvent.setup();
		render(<Setup />);
		await screen.findByTestId("mobile-gateway-setup");
		await user.type(screen.getByTestId("mobile-gateway-address"), HOME);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		await screen.findByTestId("mobile-gateway-unreachable");
		await user.click(screen.getByRole("button", { name: "Change gateway" }));
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(screen.getByTestId("mobile-gateway-address")).toHaveValue("");
		expect(calls("mobile_gateway_set")).toEqual([]);
	});

	it("uses the native probe for an opaque first gateway answer before saving", async () => {
		const Setup = await freshSetup();
		app(savedList(), {
			probe_gateway: () => {
				throw new Error("the gateway is down");
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => opaque),
		);
		const user = userEvent.setup();
		render(<Setup />);
		await screen.findByTestId("mobile-gateway-setup");
		await user.type(screen.getByTestId("mobile-gateway-address"), HOME);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		expect(await screen.findByTestId("mobile-gateway-unreachable")).toBeInTheDocument();
		expect(calls("probe_gateway")).toEqual([{ address: HOME }]);
		expect(calls("mobile_gateway_set")).toEqual([]);
	});

	it("saves a first gateway when the native probe confirms an opaque answer", async () => {
		const Setup = await freshSetup();
		app(savedList(), { probe_gateway: () => ({ setup: false, signedIn: false }) });
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => opaque),
		);
		const user = userEvent.setup();
		render(<Setup />);
		await screen.findByTestId("mobile-gateway-setup");
		await user.type(screen.getByTestId("mobile-gateway-address"), HOME);
		await user.click(screen.getByTestId("mobile-gateway-submit"));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: HOME, name: "" }]),
		);
		expect(calls("probe_gateway")).toEqual([{ address: HOME }]);
	});

	it("opens the active gateway after showing loading", async () => {
		const Setup = await freshSetup();
		app(savedList(HOME, LAB));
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
		expect(await screen.findByText("Connecting to home.example.ts.net…")).toBeInTheDocument();
		expect(navigate).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledWith(
			`${HOME}/`,
			expect.objectContaining({ mode: "no-cors", cache: "no-store" }),
		);
		resolveFetch?.(new Response(null, { status: 200 }));
		await waitFor(() => expect(navigate).toHaveBeenCalledWith(`${HOME}/`));
	});

	it("shows an error with Retry when the active gateway is unreachable", async () => {
		const Setup = await freshSetup();
		app(savedList(HOME));
		const down = new Set([HOME]);
		network(down);
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		expect(await screen.findByTestId("mobile-gateway-unreachable-error")).toHaveTextContent(
			`Could not reach ${HOME}`,
		);
		down.clear();
		const user = userEvent.setup();
		await user.click(screen.getByTestId("mobile-gateway-retry"));
		await waitFor(() => expect(navigate).toHaveBeenCalledWith(`${HOME}/`));
	});

	it("goes from an unreachable start to the list without forgetting anything", async () => {
		const Setup = await freshSetup();
		app(savedList(HOME, LAB));
		network(new Set([HOME]));
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		await screen.findByTestId("mobile-gateway-unreachable");
		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "Gateways" }));
		expect(await screen.findByTestId("saved-gateway-home.example.ts.net")).toHaveTextContent(
			"offline",
		);
		expect(calls("mobile_gateway_forget")).toEqual([]);
		await user.click(screen.getByTestId("saved-gateway-lab.example.ts.net"));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: LAB, name: "" }]),
		);
	});

	it("surfaces and logs a saved list read error instead of silently showing first run", async () => {
		const Setup = await freshSetup();
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		app(savedList(), {
			mobile_gateway_list: () => {
				throw new Error("cannot read mobile-gateway.json: expected value");
			},
		});
		render(<Setup />);
		expect(await screen.findByTestId("mobile-gateway-error")).toHaveTextContent(
			"Could not read the saved gateways: cannot read mobile-gateway.json: expected value",
		);
		expect(errorLog).toHaveBeenCalledWith(
			"acornd: could not read the saved gateways",
			expect.any(Error),
		);
	});

	it("keeps the local unreachable screen when the native probe refuses a saved gateway", async () => {
		const Setup = await freshSetup();
		app(savedList(HOME), {
			probe_gateway: () => {
				throw new Error("the gateway is down");
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => opaque),
		);
		const navigate = vi.fn();
		render(<Setup navigate={navigate} />);
		const down = await screen.findByTestId("mobile-gateway-unreachable");
		expect(down).toHaveTextContent("Can't reach the gateway");
		expect(down).not.toHaveTextContent("Cloudflare");
		expect(navigate).not.toHaveBeenCalled();
	});
});

/** The list as a gateway page asks for it: `#gateways`, with that page one entry back. */
async function openList(list: SavedGateways, down: Set<string> = new Set()) {
	const Setup = await freshSetup();
	app(list);
	network(down);
	window.history.pushState(null, "", "/#gateways");
	const navigate = vi.fn();
	const historyBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
	render(<Setup navigate={navigate} />);
	await screen.findByTestId("mobile-gateways");
	return { navigate, historyBack, user: userEvent.setup() };
}

const homeRow = "saved-gateway-home.example.ts.net";
const labRow = "saved-gateway-lab.example.ts.net";

describe("mobile gateway list", () => {
	it("shows every saved gateway with its state instead of connecting", async () => {
		const { navigate } = await openList(savedList(HOME, LAB), new Set([LAB]));
		await waitFor(() => expect(screen.getByTestId(homeRow)).toHaveTextContent("connected"));
		expect(screen.getByTestId(homeRow)).toHaveTextContent("active");
		expect(screen.getByTestId(homeRow)).toHaveAttribute("aria-current", "true");
		expect(screen.getByTestId(labRow)).toHaveTextContent("lab");
		expect(screen.getByTestId(labRow)).toHaveTextContent("offline · lab.example.ts.net");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("switches to a gateway that answers", async () => {
		const { user } = await openList(savedList(HOME, LAB));
		await user.click(screen.getByTestId(labRow));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: LAB, name: "" }]),
		);
		expect(screen.getByTestId(labRow)).toHaveTextContent("connecting…");
	});

	it("stays on the list when the other gateway does not answer", async () => {
		const down = new Set([LAB]);
		const { user } = await openList(savedList(HOME, LAB), down);
		await user.click(screen.getByTestId(labRow));
		expect(await screen.findByTestId("gateway-switch-error")).toHaveTextContent(
			"No answer from lab.example.ts.net",
		);
		expect(calls("mobile_gateway_set")).toEqual([]);

		down.clear();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		await waitFor(() => expect(calls("mobile_gateway_set")).toHaveLength(1));
	});

	it("drops the no-answer message once a check finds the gateway again", async () => {
		const down = new Set([LAB]);
		const { user } = await openList(savedList(HOME, LAB), down);
		await user.click(screen.getByTestId(labRow));
		await screen.findByTestId("gateway-switch-error");
		await user.click(screen.getByTestId("edit-gateway-lab.example.ts.net"));
		down.clear();
		await user.click(screen.getByTestId("gateway-check"));
		await waitFor(() =>
			expect(screen.getByTestId("gateway-detail")).toHaveTextContent("online"),
		);
		expect(screen.queryByTestId("gateway-switch-error")).not.toBeInTheDocument();
	});

	it("goes back to the gateway page the list was opened from", async () => {
		const { user, historyBack, navigate } = await openList(savedList(HOME, LAB));
		await user.click(screen.getByTestId(homeRow));
		await waitFor(() => expect(historyBack).toHaveBeenCalledTimes(1));
		expect(navigate).not.toHaveBeenCalled();
		expect(calls("mobile_gateway_set")).toEqual([]);
	});

	it.each([
		["the Back button", () => userEvent.click(screen.getByRole("button", { name: "Back" }))],
		["native back", pressNativeBack],
	])("goes back at once on %s, without a connecting screen", async (_, back) => {
		const { historyBack } = await openList(savedList(HOME, LAB));
		// A probe that never answers: Back must not wait for one.
		vi.stubGlobal(
			"fetch",
			vi.fn(() => new Promise<Response>(() => {})),
		);
		await back();
		expect(historyBack).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("mobile-gateway-opening")).not.toBeInTheDocument();
		expect(screen.getByTestId("mobile-gateways")).toBeInTheDocument();
	});

	it("does not go back to the page of a gateway the list found down", async () => {
		const { user, historyBack } = await openList(savedList(HOME, LAB), new Set([HOME]));
		await waitFor(() => expect(screen.getByTestId(homeRow)).toHaveTextContent("offline"));
		await user.click(screen.getByRole("button", { name: "Back" }));
		expect(await screen.findByTestId("mobile-gateway-unreachable")).toBeInTheDocument();
		expect(historyBack).not.toHaveBeenCalled();
	});

	it("opens the new gateway, not the old page, after the active one is forgotten", async () => {
		const { user, historyBack, navigate } = await openList(savedList(HOME, LAB));
		await user.click(screen.getByTestId("edit-gateway-home.example.ts.net"));
		await user.click(screen.getByTestId("gateway-forget"));
		await user.click(screen.getByTestId("gateway-forget-confirm"));
		await user.click(await screen.findByRole("button", { name: "Back" }));
		await waitFor(() => expect(navigate).toHaveBeenCalledWith(`${LAB}/`));
		expect(historyBack).not.toHaveBeenCalled();
	});

	it("saves a new gateway only once it answers", async () => {
		const down = new Set(["https://typo.example.ts.net"]);
		const { user } = await openList(savedList(HOME), down);
		await user.click(screen.getByTestId("connect-gateway"));
		await user.click(screen.getByTestId("gateway-connect-submit"));
		expect(screen.getByTestId("gateway-connect-error")).toHaveTextContent(
			"Gateway address is required",
		);
		await user.type(screen.getByLabelText("Address"), "https://typo.example.ts.net");
		await user.click(screen.getByTestId("gateway-connect-submit"));
		expect(await screen.findByText("No answer from this address")).toBeInTheDocument();
		expect(calls("mobile_gateway_set")).toEqual([]);

		await user.clear(screen.getByLabelText("Address"));
		await user.type(screen.getByLabelText("Address"), LAB);
		await user.type(screen.getByLabelText("Name"), "lab");
		await user.click(screen.getByTestId("gateway-connect-submit"));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([{ address: LAB, name: "lab" }]),
		);
	});

	it("does not move to a gateway whose sheet was closed before it answered", async () => {
		const { user } = await openList(savedList(HOME));
		let answer: ((value: Response) => void) | undefined;
		vi.stubGlobal(
			"fetch",
			vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						answer = resolve;
					}),
			),
		);
		await user.click(screen.getByTestId("connect-gateway"));
		await user.type(screen.getByLabelText("Address"), LAB);
		await user.click(screen.getByTestId("gateway-connect-submit"));
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await act(async () => answer?.(new Response(null, { status: 200 })));
		expect(calls("mobile_gateway_set")).toEqual([]);
	});

	it("renames without probing and checks a changed address before saving it", async () => {
		const down = new Set(["https://typo.example.ts.net"]);
		const { user } = await openList(savedList(HOME, LAB), down);
		await user.click(screen.getByTestId("edit-gateway-lab.example.ts.net"));
		expect(screen.getByTestId("gateway-save")).toBeDisabled();

		await user.clear(screen.getByLabelText("Name"));
		await user.type(screen.getByLabelText("Name"), "Home lab");
		await user.click(screen.getByTestId("gateway-save"));
		expect(await screen.findByText("Saved")).toBeInTheDocument();
		expect(calls("mobile_gateway_update")).toEqual([
			{ address: LAB, next: LAB, name: "Home lab" },
		]);
		expect(screen.getByTestId("gateway-save")).toBeDisabled();

		await user.clear(screen.getByLabelText("Address"));
		await user.type(screen.getByLabelText("Address"), "https://typo.example.ts.net");
		await user.click(screen.getByTestId("gateway-save"));
		expect(await screen.findByTestId("gateway-save-error")).toHaveTextContent(
			"No answer from this address",
		);
		expect(calls("mobile_gateway_update")).toHaveLength(1);

		await user.clear(screen.getByLabelText("Address"));
		await user.type(screen.getByLabelText("Address"), "https://moved.example.ts.net/");
		await user.click(screen.getByTestId("gateway-save"));
		await waitFor(() => expect(calls("mobile_gateway_update")).toHaveLength(2));
		expect(calls("mobile_gateway_update")[1]).toEqual({
			address: LAB,
			next: "https://moved.example.ts.net",
			name: "Home lab",
		});
		// The screen follows the gateway to its new address.
		expect(screen.getByLabelText("Address")).toHaveValue("https://moved.example.ts.net");
		await user.click(screen.getByTestId("gateway-switch"));
		await waitFor(() =>
			expect(calls("mobile_gateway_set")).toEqual([
				{ address: "https://moved.example.ts.net", name: "" },
			]),
		);
	});

	it("forgets only after a confirmation, and shows setup when nothing is left", async () => {
		const { user } = await openList(savedList(HOME));
		await user.click(screen.getByTestId("edit-gateway-home.example.ts.net"));
		expect(screen.queryByTestId("gateway-switch")).not.toBeInTheDocument();
		await user.click(screen.getByTestId("gateway-forget"));
		expect(screen.getByTestId("gateway-forget-sheet")).toHaveTextContent(
			"Forget home.example.ts.net?",
		);
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(calls("mobile_gateway_forget")).toEqual([]);

		await user.click(screen.getByTestId("gateway-forget"));
		await user.click(screen.getByTestId("gateway-forget-confirm"));
		expect(await screen.findByTestId("mobile-gateway-setup")).toBeInTheDocument();
		expect(calls("mobile_gateway_forget")).toEqual([{ address: HOME }]);
	});

	it("closes a sheet, then the details, then the list on native back", async () => {
		const { user, historyBack } = await openList(savedList(HOME, LAB));
		await user.click(screen.getByTestId("edit-gateway-lab.example.ts.net"));
		await user.click(screen.getByTestId("gateway-forget"));

		await pressNativeBack();
		expect(screen.queryByTestId("gateway-forget-sheet")).not.toBeInTheDocument();
		expect(screen.getByTestId("gateway-detail")).toBeInTheDocument();

		await pressNativeBack();
		expect(screen.queryByTestId("gateway-detail")).not.toBeInTheDocument();
		expect(screen.getByTestId(labRow)).toBeInTheDocument();

		await pressNativeBack();
		await waitFor(() => expect(historyBack).toHaveBeenCalledTimes(1));
	});
});
