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
}

function installGatewayFetch(phase: SessionPhase): void {
	const json = (value: unknown, status = 200): Response =>
		new Response(JSON.stringify(value), {
			status,
			headers: { "content-type": "application/json" },
		});
	const text = (value: string, status: number): Response =>
		new Response(value, { status, headers: { "content-type": "text/plain" } });
	const session = (): unknown => ({
		setup: phase.mode === "setup",
		owner: phase.mode === "signedin" ? "ada@example.com" : "",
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
			if (url === "/api/session" && method === "GET") return json(session());
			if (url === "/api/setup/claim" && method === "POST") {
				if (body.code !== "K7QM-2XPD") return text("wrong setup code", 401);
				if (typeof body.password !== "string" || body.password.length < 12) {
					return text("password must be at least 12 characters", 400);
				}
				phase.mode = "signedin";
				return json({ email: body.email, name: body.name });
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
}

beforeEach(() => {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/setup");
});

afterEach(() => {
	vi.unstubAllGlobals();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.history.replaceState({}, "", "/");
});

describe("web session gate", () => {
	it("claims a fresh install with a prefilled setup code and drops it from the URL", async () => {
		const phase: SessionPhase = { mode: "setup" };
		installGatewayFetch(phase);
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
