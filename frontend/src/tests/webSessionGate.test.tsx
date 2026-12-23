import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppBridge } from "../bridge";
import type { WebSessionGate as WebSessionGateComponent } from "../views/WebSessionGate";

async function freshGate(): Promise<{
	bridge: AppBridge;
	Gate: typeof WebSessionGateComponent;
}> {
	vi.resetModules();
	const { createWebBridge } = await import("../bridgeWeb");
	const { WebSessionGate } = await import("../views/WebSessionGate");
	const bridge = createWebBridge();
	window.__ACORND_TEST_BRIDGE__ = bridge;
	return { bridge, Gate: WebSessionGate };
}

interface SessionPhase {
	mode: "setup" | "signedout" | "signedin";
	linkError?: { status: number; message: string } | undefined;
}

interface FetchCall {
	url: string;
	method: string;
	body: Record<string, unknown>;
}

function installGatewayFetch(phase: SessionPhase): FetchCall[] {
	const calls: FetchCall[] = [];
	const json = (value: unknown, status = 200): Response =>
		new Response(JSON.stringify(value), {
			status,
			headers: { "content-type": "application/json" },
		});
	const text = (value: string, status: number): Response =>
		new Response(value, { status, headers: { "content-type": "text/plain" } });
	const session = (): unknown => ({
		setup: phase.mode === "setup",
		email: phase.mode === "signedin" ? "ada@example.com" : "",
		signedIn: phase.mode === "signedin",
		verified: phase.mode === "signedin",
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const method = init?.method ?? "GET";
			const body =
				typeof init?.body === "string"
					? (JSON.parse(init.body) as Record<string, unknown>)
					: {};
			calls.push({ url, method, body });
			if (url === "/api/session" && method === "GET") return json(session());
			if (url === "/api/setup/claim" && method === "POST") {
				const normalized = String(body.code ?? "")
					.toUpperCase()
					.replace(/[-\s#]/g, "");
				if (normalized !== "K7QM2XPD") return text("wrong setup code", 401);
				if (typeof body.password !== "string" || body.password.length < 12) {
					return text("password must be at least 12 characters", 400);
				}
				phase.mode = "signedin";
				return json({ email: body.email, name: body.name });
			}
			if (url === "/api/links/redeem" && method === "POST") {
				if (phase.linkError !== undefined) {
					return text(phase.linkError.message, phase.linkError.status);
				}
				if (body.token === "WRONG-TOKEN-2345" || (body.token === "" && body.code === "")) {
					return text("this link is not valid: ask the admin for a new one", 401);
				}
				if (typeof body.password !== "string" || body.password.length < 12) {
					return text("password must be at least 12 characters", 400);
				}
				phase.mode = "signedin";
				return json(session());
			}
			if (url === "/api/session/token" && method === "POST") {
				if (body.secret !== "install-token") return text("wrong secret", 401);
				phase.mode = "signedin";
				return json(session());
			}
			if (url === "/api/session" && method === "DELETE") {
				phase.mode = "signedout";
				return json(session());
			}
			if (url === "/api/workspaces" && method === "GET") {
				if (phase.mode !== "signedin") return text("no cookie", 401);
				return json({ workspacesDir: "", workspaces: [], engines: [] });
			}
			return text("unexpected", 404);
		}),
	);
	return calls;
}

beforeEach(() => {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/");
});

afterEach(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/");
});

describe("web session gate", () => {
	it("claims a fresh install with an old ?code link and drops it from the URL", async () => {
		const phase: SessionPhase = { mode: "setup" };
		const calls = installGatewayFetch(phase);
		window.history.replaceState({}, "", "/setup?code=K7QM-2XPD");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const code = await screen.findByTestId("web-claim-code");
		expect(code).toHaveValue("K7QM-2XPD");
		expect(screen.queryByLabelText(/address/i)).not.toBeInTheDocument();

		await user.type(screen.getByLabelText("Admin email"), "ada@example.com");
		await user.type(screen.getByLabelText("Name"), "Ada");
		await user.type(screen.getByLabelText("Password"), "a long enough password");
		await user.click(screen.getByTestId("web-claim-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(window.location.search).toBe("");
		const claimCall = calls.find((call) => call.url === "/api/setup/claim");
		expect(claimCall?.body).toEqual({
			code: "K7QM-2XPD",
			email: "ada@example.com",
			name: "Ada",
			password: "a long enough password",
			client: "web",
		});
	});

	it("reads the claim token from the URL fragment and posts it in the body", async () => {
		const phase: SessionPhase = { mode: "setup" };
		const calls = installGatewayFetch(phase);
		window.history.replaceState({}, "", "/setup#k7qm2xpd");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const code = await screen.findByTestId("web-claim-code");
		expect(code).toHaveValue("k7qm2xpd");
		await user.type(screen.getByLabelText("Admin email"), "ada@example.com");
		await user.type(screen.getByLabelText("Name"), "Ada");
		await user.type(screen.getByLabelText("Password"), "a long enough password");
		await user.click(screen.getByTestId("web-claim-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(window.location.hash).toBe("");
		const claimCall = calls.find((call) => call.url === "/api/setup/claim");
		expect(claimCall?.body).toMatchObject({ code: "k7qm2xpd" });
		// The token never travelled in a request URL.
		expect(calls.every((call) => !call.url.includes("k7qm2xpd"))).toBe(true);
	});

	it.each([
		{ page: "invite", heading: "Accept your invite", codeLabel: "Invite code" },
		{ page: "reset", heading: "Reset your password", codeLabel: "Reset code" },
	] as const)(
		"redeems a $page fragment token with a password and enters the app",
		async ({ page, heading, codeLabel }) => {
			const phase: SessionPhase = { mode: "signedout" };
			const calls = installGatewayFetch(phase);
			window.history.replaceState({}, "", `/${page}#K7QM2XPD2345ABCD`);
			const { Gate } = await freshGate();
			const user = userEvent.setup();
			render(
				<Gate>
					<div data-testid="console-inside">console</div>
				</Gate>,
			);
			expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
			const code = screen.getByLabelText(codeLabel);
			expect(code).toHaveValue("K7QM2XPD2345ABCD");
			await user.type(screen.getByLabelText("Password"), "a fresh long password");
			await user.click(screen.getByTestId(`web-${page}-submit`));
			expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
			expect(window.location.pathname).toBe("/");
			expect(window.location.hash).toBe("");
			const redeem = calls.find((call) => call.url === "/api/links/redeem");
			expect(redeem?.body).toEqual({
				token: "K7QM2XPD2345ABCD",
				password: "a fresh long password",
				client: "web",
			});
			expect(calls.every((call) => !call.url.includes("K7QM2XPD2345ABCD"))).toBe(true);
		},
	);

	it("accepts a typed invite code and shows the server sentence when it is refused", async () => {
		const phase: SessionPhase = {
			mode: "signedout",
			linkError: {
				status: 410,
				message: "this link has expired: ask the admin for a new one",
			},
		};
		installGatewayFetch(phase);
		window.history.replaceState({}, "", "/invite");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await user.type(await screen.findByLabelText("Invite code"), "K7QM-2XPD-2345-ABCD");
		await user.type(screen.getByLabelText("Password"), "a fresh long password");
		await user.click(screen.getByTestId("web-invite-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"this link has expired: ask the admin for a new one",
		);
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();
	});

	it("shows an invalid reset link refusal and keeps the form", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		window.history.replaceState({}, "", "/reset#WRONG-TOKEN-2345");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		expect(await screen.findByLabelText("Reset code")).toHaveValue("WRONG-TOKEN-2345");
		await user.type(screen.getByLabelText("Password"), "a fresh long password");
		await user.click(screen.getByTestId("web-reset-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"this link is not valid",
		);
		expect(screen.getByTestId("web-session-gate")).toBeInTheDocument();
	});

	it("shows claim and sign-in refusals, and returns to sign-in after a 401", async () => {
		const phase: SessionPhase = { mode: "setup" };
		installGatewayFetch(phase);
		window.history.replaceState({}, "", "/setup");
		const { bridge, Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await user.type(await screen.findByLabelText("Setup code"), "WRONG");
		await user.type(screen.getByLabelText("Admin email"), "ada@example.com");
		await user.type(screen.getByLabelText("Name"), "Ada");
		await user.type(screen.getByLabelText("Password"), "a long enough password");
		await user.click(screen.getByTestId("web-claim-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"wrong setup code",
		);

		phase.mode = "signedout";
		fireEvent(window, new Event("acornd:session-changed"));
		const secret = await screen.findByTestId("web-sign-in-secret");
		expect(screen.queryByLabelText(/address/i)).not.toBeInTheDocument();
		await user.type(secret, "wrong");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent("wrong secret");

		await user.clear(secret);
		await user.type(secret, "install-token");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();

		phase.mode = "signedout";
		await expect(bridge.listWorkspaces()).rejects.toThrow("no cookie");
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"Your session ended. Sign in again.",
		);
		await waitFor(() => expect(screen.getByTestId("web-sign-in-secret")).toBeInTheDocument());
	});

	it("signs out from the session changed event without keeping the console", async () => {
		const phase: SessionPhase = { mode: "signedin" };
		installGatewayFetch(phase);
		const { bridge, Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		await bridge.signOut();
		fireEvent(window, new Event("acornd:session-changed"));
		expect(await screen.findByTestId("web-sign-in-secret")).toBeInTheDocument();
	});
});
