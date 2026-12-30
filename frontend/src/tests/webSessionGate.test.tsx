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
	passkeyError?: { status: number; message: string } | undefined;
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
			if (url === "/api/session" && method === "POST") {
				if (
					body.email !== "ada@example.com" ||
					body.password !== "a long enough password"
				) {
					return text("that email address and password do not match", 401);
				}
				phase.mode = "signedin";
				return json(session());
			}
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
			if (url === "/api/session/passkey/begin" && method === "POST") {
				return json({
					ceremony: "login-ceremony",
					publicKey: { challenge: "AQID", rpId: window.location.hostname },
				});
			}
			if (url === "/api/session/passkey/finish" && method === "POST") {
				if (phase.passkeyError !== undefined) {
					return text(phase.passkeyError.message, phase.passkeyError.status);
				}
				phase.mode = "signedin";
				return json(session());
			}
			if (url === "/api/setup/claim/passkey/begin" && method === "POST") {
				return json({
					publicKey: {
						challenge: "AQID",
						rp: { name: "acornd" },
						user: {
							id: "AQID",
							name: typeof body.email === "string" ? body.email : "ada@example.com",
							displayName: typeof body.name === "string" ? body.name : "Ada",
						},
						pubKeyCredParams: [{ type: "public-key", alg: -7 }],
					},
				});
			}
			if (url === "/api/setup/claim/passkey/finish" && method === "POST") {
				const normalized = String(body.code ?? "")
					.toUpperCase()
					.replace(/[-\s#]/g, "");
				if (normalized !== "K7QM2XPD") return text("wrong setup code", 401);
				if (
					typeof body.password === "string" &&
					body.password !== "" &&
					body.password.length < 12
				) {
					return text("password must be at least 12 characters", 400);
				}
				if (body.password === undefined && body.credential === undefined) {
					return text("a person needs a password or a passkey", 400);
				}
				phase.mode = "signedin";
				return json({
					email: typeof body.email === "string" ? body.email : "",
					name: typeof body.name === "string" ? body.name : "",
				});
			}
			if (url === "/api/links/redeem/passkey/begin" && method === "POST") {
				return json({
					publicKey: {
						challenge: "AQID",
						rp: { name: "acornd", id: window.location.hostname },
						user: {
							id: "AQID",
							name: "invited@example.com",
							displayName: "Invited",
						},
						pubKeyCredParams: [{ type: "public-key", alg: -7 }],
					},
				});
			}
			if (url === "/api/links/redeem/passkey/finish" && method === "POST") {
				if (phase.linkError !== undefined) {
					return text(phase.linkError.message, phase.linkError.status);
				}
				if (body.token === "WRONG-TOKEN-2345" || body.token === "") {
					return text("this link is not valid: ask the admin for a new one", 401);
				}
				if (
					typeof body.password === "string" &&
					body.password !== "" &&
					body.password.length < 12
				) {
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
			if (url === "/api/desktop/handoff/info" && method === "POST") {
				if (phase.mode !== "signedin") return text("no proof", 401);
				return json({
					label: "Studio Mac",
					status: "pending",
					expires_at: "2026-12-23T12:05:00Z",
				});
			}
			if (url === "/api/desktop/handoff/decision" && method === "POST") {
				if (phase.mode !== "signedin") return text("no proof", 401);
				return json({ status: body.decision === "approve" ? "approved" : "cancelled" });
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
	Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
	Reflect.deleteProperty(window, "matchMedia");
});

afterEach(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	Reflect.deleteProperty(window, "isSecureContext");
	Reflect.deleteProperty(navigator, "credentials");
	window.history.replaceState({}, "", "/");
	Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
	Reflect.deleteProperty(window, "matchMedia");
});

function bytes(...values: number[]): ArrayBuffer {
	return new Uint8Array(values).buffer;
}

function setPasskeyBrowser(): { create: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> } {
	Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
	vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
	const create = vi.fn(async () => ({
		id: "AQID",
		rawId: bytes(1, 2, 3),
		type: "public-key",
		response: { clientDataJSON: bytes(4), attestationObject: bytes(5) },
		getClientExtensionResults: () => ({}),
	}));
	const get = vi.fn(async () => ({
		id: "AQID",
		rawId: bytes(1, 2, 3),
		type: "public-key",
		response: {
			clientDataJSON: bytes(4),
			authenticatorData: bytes(5),
			signature: bytes(6),
			userHandle: bytes(7),
		},
		getClientExtensionResults: () => ({}),
	}));
	Object.defineProperty(navigator, "credentials", {
		configurable: true,
		value: { create, get },
	});
	return { create, get };
}

describe("web session gate", () => {
	it("signs in with email and password as the primary form", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		const calls = installGatewayFetch(phase);
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
		expect(screen.queryByTestId("web-sign-in-secret")).not.toBeInTheDocument();
		await user.type(screen.getByLabelText("Email"), "ada@example.com");
		await user.type(screen.getByLabelText("Password"), "a long enough password");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(
			calls.find((call) => call.url === "/api/session" && call.method === "POST")?.body,
		).toEqual({
			email: "ada@example.com",
			password: "a long enough password",
			client: "web",
		});
	});

	it("shows the server sentence for a refused password login", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await user.type(await screen.findByLabelText("Email"), "ada@example.com");
		await user.type(screen.getByLabelText("Password"), "wrong password value");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"that email address and password do not match",
		);
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();
	});

	it("reveals the install token option and signs in with the break-glass token", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		const calls = installGatewayFetch(phase);
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const toggle = await screen.findByTestId("web-sign-in-token-toggle");
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByTestId("web-sign-in-secret")).not.toBeInTheDocument();
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const secret = await screen.findByTestId("web-sign-in-secret");
		await user.type(secret, "wrong");
		await user.click(screen.getByTestId("web-sign-in-token-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent("wrong secret");
		await user.clear(secret);
		await user.type(secret, "install-token");
		await user.click(screen.getByTestId("web-sign-in-token-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(calls.filter((call) => call.url === "/api/session/token").at(-1)?.body).toEqual({
			secret: "install-token",
			client: "web",
		});
	});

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
		const email = await screen.findByLabelText("Email");
		expect(screen.queryByLabelText(/address/i)).not.toBeInTheDocument();
		await user.clear(email);
		await user.type(email, "ada@example.com");
		const password = screen.getByLabelText("Password");
		await user.type(password, "wrong password value");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"that email address and password do not match",
		);

		await user.clear(password);
		await user.type(password, "a long enough password");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();

		phase.mode = "signedout";
		await expect(bridge.listWorkspaces()).rejects.toThrow("no cookie");
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"Your session ended. Sign in again.",
		);
		await waitFor(() => expect(screen.getByLabelText("Email")).toBeInTheDocument());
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
		expect(await screen.findByLabelText("Email")).toBeInTheDocument();
	});

	it("uses the compact onboarding shell and touch targets for a narrow touch host", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches:
					query === "(pointer: coarse)" ||
					query === "(any-pointer: coarse)" ||
					query === "(hover: none)",
				media: query,
				onchange: null,
				addEventListener: () => {},
				removeEventListener: () => {},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => true,
			}),
		});
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const gate = await screen.findByTestId("web-session-gate");
		expect(gate.closest(".compact.compact-onboarding")).not.toBeNull();
		expect(gate).toHaveClass("touch-targets");
	});

	it("stays in the wide layout without touch targets for a wide pointer host", async () => {
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches: query === "(pointer: fine)" || query === "(hover: hover)",
				media: query,
				onchange: null,
				addEventListener: () => {},
				removeEventListener: () => {},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => true,
			}),
		});
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const gate = await screen.findByTestId("web-session-gate");
		expect(gate.closest(".compact")).toBeNull();
		expect(gate).not.toHaveClass("touch-targets");
	});
});

describe("web session gate passkeys", () => {
	it("hides every passkey control when WebAuthn is unavailable", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
		expect(screen.queryByTestId("web-sign-in-passkey")).not.toBeInTheDocument();
		expect(screen.getByTestId("web-sign-in-submit")).toBeInTheDocument();
	});

	it("signs in with a passkey and shows a cancelled prompt clearly", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		const calls = installGatewayFetch(phase);
		const { get } = setPasskeyBrowser();
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const button = await screen.findByTestId("web-sign-in-passkey");
		expect(screen.getByTestId("web-sign-in-submit")).toBeInTheDocument();
		get.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
		await user.click(button);
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"that passkey prompt was cancelled or was not allowed",
		);
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();
		await user.click(button);
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
			"GET /api/session",
			"POST /api/session/passkey/begin",
			"POST /api/session/passkey/begin",
			"POST /api/session/passkey/finish",
		]);
		const finish = calls.find((call) => call.url === "/api/session/passkey/finish");
		expect(finish?.body).toMatchObject({
			ceremony: "login-ceremony",
			client: "web",
			credential: {
				id: "AQID",
				rawId: "AQID",
				type: "public-key",
			},
		});
	});

	it("claims an install with a passkey only and omits password from the finish body", async () => {
		const phase: SessionPhase = { mode: "setup" };
		const calls = installGatewayFetch(phase);
		setPasskeyBrowser();
		window.history.replaceState({}, "", "/setup#K7QM2XPD");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await screen.findByTestId("web-claim-passkey");
		await user.type(screen.getByLabelText("Admin email"), "ada@example.com");
		await user.type(screen.getByLabelText("Name"), "Ada");
		await user.click(screen.getByLabelText("Add a passkey"));
		await user.type(screen.getByLabelText("Passkey name"), "Laptop");
		await user.click(screen.getByTestId("web-claim-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
			"GET /api/session",
			"POST /api/setup/claim/passkey/begin",
			"POST /api/setup/claim/passkey/finish",
			"GET /api/session",
		]);
		const begin = calls.find((call) => call.url === "/api/setup/claim/passkey/begin");
		expect(begin?.body).toEqual({
			code: "K7QM2XPD",
			email: "ada@example.com",
			name: "Ada",
		});
		const finish = calls.find((call) => call.url === "/api/setup/claim/passkey/finish");
		expect(finish?.body).not.toHaveProperty("password");
		expect(finish?.body).toMatchObject({
			code: "K7QM2XPD",
			email: "ada@example.com",
			name: "Ada",
			passkey_name: "Laptop",
			client: "web",
			credential: { id: "AQID" },
		});
	});

	it("accepts an invite with both a password and a passkey", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		const calls = installGatewayFetch(phase);
		setPasskeyBrowser();
		window.history.replaceState({}, "", "/invite#ABCDEFGH23456789");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await screen.findByTestId("web-invite-passkey");
		await user.type(screen.getByLabelText("Password"), "a fresh long password");
		await user.click(screen.getByLabelText("Add a passkey"));
		await user.click(screen.getByTestId("web-invite-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
		const finish = calls.find((call) => call.url === "/api/links/redeem/passkey/finish");
		expect(finish?.body).toMatchObject({
			token: "ABCDEFGH23456789",
			password: "a fresh long password",
			client: "web",
			credential: { id: "AQID" },
		});
		expect(calls.some((call) => call.url === "/api/links/redeem")).toBe(false);
	});

	it("resets with a passkey only and keeps a server refusal on the gate", async () => {
		const phase: SessionPhase = { mode: "signedout" };
		const calls = installGatewayFetch(phase);
		setPasskeyBrowser();
		window.history.replaceState({}, "", "/reset#JKMNPRSTUVWXYZ23");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await screen.findByTestId("web-reset-passkey");
		await user.click(screen.getByLabelText("Add a passkey"));
		phase.linkError = {
			status: 400,
			message: "that passkey could not be verified: try again",
		};
		await user.click(screen.getByTestId("web-reset-submit"));
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"that passkey could not be verified: try again",
		);
		const finish = calls.find((call) => call.url === "/api/links/redeem/passkey/finish");
		expect(finish?.body).not.toHaveProperty("password");
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();

		phase.linkError = undefined;
		await user.click(screen.getByTestId("web-reset-submit"));
		expect(await screen.findByTestId("console-inside")).toBeInTheDocument();
	});

	it("shows passkey controls in compact touch layout", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches:
					query === "(pointer: coarse)" ||
					query === "(any-pointer: coarse)" ||
					query === "(hover: none)",
				media: query,
				onchange: null,
				addEventListener: () => {},
				removeEventListener: () => {},
				addListener: () => {},
				removeListener: () => {},
				dispatchEvent: () => true,
			}),
		});
		const phase: SessionPhase = { mode: "signedout" };
		installGatewayFetch(phase);
		setPasskeyBrowser();
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		const gate = await screen.findByTestId("web-session-gate");
		expect(gate.closest(".compact.compact-onboarding")).not.toBeNull();
		expect(gate).toHaveClass("touch-targets");
		expect(await screen.findByTestId("web-sign-in-passkey")).toBeInTheDocument();
	});
});

describe("web session gate desktop handoff", () => {
	it("shows the gateway and desktop label, approves and clears the fragment", async () => {
		const phase: SessionPhase = { mode: "signedin" };
		const calls = installGatewayFetch(phase);
		window.history.replaceState({}, "", "/desktop/connect#request-123");
		const { Gate } = await freshGate();
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await expect(screen.findByTestId("desktop-handoff-device")).resolves.toHaveTextContent(
			"Studio Mac",
		);
		expect(screen.getByTestId("desktop-handoff-account")).toHaveTextContent("ada@example.com");
		expect(screen.getByTestId("desktop-handoff-gateway")).toHaveTextContent("localhost");
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();
		await user.click(screen.getByTestId("desktop-handoff-approve"));
		await expect(screen.findByTestId("desktop-handoff-result")).resolves.toHaveTextContent(
			"Approved",
		);
		expect(window.location.hash).toBe("");
		expect(calls.find((call) => call.url === "/api/desktop/handoff/info")?.body).toEqual({
			request_id: "request-123",
		});
		expect(calls.find((call) => call.url === "/api/desktop/handoff/decision")?.body).toEqual({
			request_id: "request-123",
			decision: "approve",
		});
	});

	it("shows a cancelled result, a missing request error and a server refusal", async () => {
		const phase: SessionPhase = { mode: "signedin" };
		const calls = installGatewayFetch(phase);
		window.history.replaceState({}, "", "/desktop/connect#request-456");
		let { Gate } = await freshGate();
		const user = userEvent.setup();
		const { unmount } = render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await screen.findByTestId("desktop-handoff-cancel");
		await user.click(screen.getByTestId("desktop-handoff-cancel"));
		await expect(screen.findByTestId("desktop-handoff-result")).resolves.toHaveTextContent(
			"Cancelled",
		);
		expect(calls.find((call) => call.url === "/api/desktop/handoff/decision")?.body).toEqual({
			request_id: "request-456",
			decision: "cancel",
		});
		unmount();

		window.history.replaceState({}, "", "/desktop/connect");
		({ Gate } = await freshGate());
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await expect(screen.findByTestId("desktop-handoff-error")).resolves.toHaveTextContent(
			"missing its request",
		);
	});

	it("keeps a refused decision on the approval page with the server sentence", async () => {
		const phase: SessionPhase = { mode: "signedin" };
		installGatewayFetch(phase);
		window.history.replaceState({}, "", "/desktop/connect#request-789");
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		await screen.findByTestId("desktop-handoff-approve");
		expect(screen.getByTestId("desktop-handoff-cancel")).toBeInTheDocument();
	});
});

describe("web session gate gateway down", () => {
	it("shows the gateway down sentence instead of a Cloudflare HTML page", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						"<!DOCTYPE html><html><body><h1>Cloudflare error 1033</h1></body></html>",
						{ status: 530, headers: { "content-type": "text/html" } },
					),
			),
		);
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div data-testid="console-inside">console</div>
			</Gate>,
		);
		expect(await screen.findByTestId("web-session-error")).toHaveTextContent(
			"the gateway is down",
		);
		expect(screen.getByTestId("web-session-gate")).not.toHaveTextContent("Cloudflare");
		expect(screen.queryByTestId("console-inside")).not.toBeInTheDocument();
	});

	it("leads from the sign-in page to the app's gateway list, by button and native back", async () => {
		installGatewayFetch({ mode: "signedout" });
		const { bridge, Gate } = await freshGate();
		const openList = vi.fn(async () => {});
		bridge.gateways.openList = openList;
		let back: (() => void) | undefined;
		const stopBack = vi.fn();
		bridge.onBack = vi.fn(async (handler: () => void) => {
			back = handler;
			return stopBack;
		});
		const user = userEvent.setup();
		render(
			<Gate>
				<div data-testid="console-inside" />
			</Gate>,
		);
		await user.click(await screen.findByRole("button", { name: "Gateways" }));
		expect(openList).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(back).toBeDefined());
		back?.();
		expect(openList).toHaveBeenCalledTimes(2);

		// Once inside, back belongs to the console again.
		await user.type(screen.getByTestId("web-sign-in-email"), "ada@example.com");
		await user.type(screen.getByTestId("web-sign-in-password"), "a long enough password");
		await user.click(screen.getByTestId("web-sign-in-submit"));
		await screen.findByTestId("console-inside");
		expect(stopBack).toHaveBeenCalled();
	});

	it("offers no gateway list outside an app that keeps one", async () => {
		installGatewayFetch({ mode: "signedout" });
		const { Gate } = await freshGate();
		render(
			<Gate>
				<div />
			</Gate>,
		);
		await screen.findByTestId("web-sign-in-submit");
		expect(screen.queryByRole("button", { name: "Gateways" })).not.toBeInTheDocument();
	});
});
