import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeError, type AppBridge, type SessionInfo } from "../bridgeContract";

const SIGNED_IN: SessionInfo = {
	setup: false,
	email: "ada@example.com",
	signedIn: true,
	verified: true,
};

function stepUpError(): BridgeError {
	return new BridgeError(
		"confirm your password to continue: this action needs a recent sign-in",
		{
			status: 403,
			code: "step_up_required",
		},
	);
}

function fakeBridge(
	overrides: {
		layoutMode?: () => "wide" | "compact";
		inputCapabilities?: () => Promise<{
			touch: boolean;
			hover: boolean;
			pointer: "coarse" | "fine";
		}>;
		addPerson?: (...args: unknown[]) => Promise<unknown>;
		verifySession?: (password: string) => Promise<SessionInfo>;
		verifySessionPasskey?: () => Promise<SessionInfo>;
		passkeysAvailable?: () => Promise<boolean>;
	} = {},
): AppBridge {
	return {
		kind: "preview",
		layoutMode: overrides.layoutMode ?? (() => "wide"),
		onLayoutChange: () => () => {},
		inputCapabilities:
			overrides.inputCapabilities ??
			(async () => ({ touch: false, hover: true, pointer: "fine" as const })),
		onInputCapabilitiesChange: () => () => {},
		verifySession:
			overrides.verifySession ??
			vi.fn(async (password: string) => {
				if (password !== "right password") {
					throw new BridgeError("that password was not right", {
						status: 401,
						code: undefined,
					});
				}
				return SIGNED_IN;
			}),
		...(overrides.verifySessionPasskey === undefined
			? {}
			: { verifySessionPasskey: overrides.verifySessionPasskey }),
		passkeysAvailable: overrides.passkeysAvailable ?? (async () => false),
		addPerson: overrides.addPerson ?? vi.fn(async () => ({ people: [] })),
	} as unknown as AppBridge;
}

async function fresh(raw: AppBridge) {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	window.__ACORND_TEST_BRIDGE__ = raw;
	const bridgeModule = await import("../bridge");
	const { StepUpDialog } = await import("../components/StepUpDialog");
	return { bridge: bridgeModule.desktopBridge(), StepUpDialog };
}

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

describe("step-up dialog and bridge interception", () => {
	it("opens on a 403 step_up_required refusal, verifies and retries once", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockResolvedValueOnce({ people: [{ email: "ana@example.com" }] });
		const verifySession = vi.fn(async (password: string) => {
			expect(password).toBe("right password");
			return SIGNED_IN;
		});
		const raw = fakeBridge({ addPerson, verifySession });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com", name: "Ana" });
		expect(await screen.findByTestId("step-up-dialog")).toBeInTheDocument();
		expect(screen.getByTestId("step-up-password")).toHaveFocus();
		expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
		await user.type(screen.getByTestId("step-up-password"), "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		await expect(pending).resolves.toEqual({ people: [{ email: "ana@example.com" }] });
		await waitFor(() => expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument());
		expect(addPerson).toHaveBeenCalledTimes(2);
		expect(addPerson).toHaveBeenNthCalledWith(1, { email: "ana@example.com", name: "Ana" });
		expect(addPerson).toHaveBeenNthCalledWith(2, { email: "ana@example.com", name: "Ana" });
		expect(verifySession).toHaveBeenCalledTimes(1);
	});

	it("keeps the prompt open on a wrong password and allows a retry", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockResolvedValueOnce({ people: [] });
		const raw = fakeBridge({ addPerson });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		await screen.findByTestId("step-up-dialog");
		const password = screen.getByTestId("step-up-password");
		await user.type(password, "wrong password");
		await user.click(screen.getByTestId("step-up-submit"));
		expect(await screen.findByTestId("step-up-error")).toHaveTextContent(
			"that password was not right",
		);
		expect(addPerson).toHaveBeenCalledTimes(1);
		await user.clear(password);
		await user.type(password, "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		await expect(pending).resolves.toEqual({ people: [] });
		expect(addPerson).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument());
	});

	it("cancels without retrying the action", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError());
		const verifySession = vi.fn(async () => SIGNED_IN);
		const raw = fakeBridge({ addPerson, verifySession });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		const settled = pending.catch((error: unknown) => error);
		await screen.findByTestId("step-up-dialog");
		await user.click(screen.getByTestId("step-up-cancel"));
		expect(await settled).toBeInstanceOf(Error);
		expect(((await settled) as Error).message).toBe("that action was cancelled");
		expect(addPerson).toHaveBeenCalledTimes(1);
		expect(verifySession).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument());
	});

	it("closes on Escape and does not let the Escape reach the view underneath", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError());
		const raw = fakeBridge({ addPerson });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const underneath = vi.fn();
		window.addEventListener("keydown", underneath);
		const pending = bridge.addPerson({ email: "ana@example.com" });
		const settled = pending.catch((error: unknown) => error);
		await screen.findByTestId("step-up-dialog");
		await user.keyboard("{Escape}");
		expect(await settled).toBeInstanceOf(Error);
		expect(((await settled) as Error).message).toBe("that action was cancelled");
		expect(underneath).not.toHaveBeenCalled();
		window.removeEventListener("keydown", underneath);
		expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument();
	});

	it("never opens the prompt for a normal action", async () => {
		const addPerson = vi.fn(async () => ({ people: [] }));
		const verifySession = vi.fn(async () => SIGNED_IN);
		const raw = fakeBridge({ addPerson, verifySession });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		await expect(bridge.addPerson({ email: "ana@example.com" })).resolves.toEqual({
			people: [],
		});
		expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument();
		expect(verifySession).not.toHaveBeenCalled();
	});

	it("retries only once when the repeated request is refused again", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockRejectedValueOnce(stepUpError());
		const raw = fakeBridge({ addPerson });
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		const settled = pending.catch((error: unknown) => error);
		await screen.findByTestId("step-up-dialog");
		await user.type(screen.getByTestId("step-up-password"), "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		await expect(settled).resolves.toMatchObject({ code: "step_up_required", status: 403 });
		expect(addPerson).toHaveBeenCalledTimes(2);
		expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument();
	});

	it("offers passkey verification and retries the action once after it succeeds", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockResolvedValueOnce({ people: [{ email: "ana@example.com" }] });
		const verifySession = vi.fn(async () => SIGNED_IN);
		const verifySessionPasskey = vi.fn(async () => SIGNED_IN);
		const raw = fakeBridge({
			addPerson,
			verifySession,
			verifySessionPasskey,
			passkeysAvailable: async () => true,
		});
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		await screen.findByTestId("step-up-dialog");
		const passkey = await screen.findByTestId("step-up-passkey");
		expect(screen.getByTestId("step-up-password")).toBeInTheDocument();
		await user.click(passkey);
		await expect(pending).resolves.toEqual({ people: [{ email: "ana@example.com" }] });
		await waitFor(() => expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument());
		expect(verifySessionPasskey).toHaveBeenCalledTimes(1);
		expect(verifySession).not.toHaveBeenCalled();
		expect(addPerson).toHaveBeenCalledTimes(2);
	});

	it("keeps the passkey prompt open on failure and falls back to the password", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockResolvedValueOnce({ people: [] });
		const verifySession = vi.fn(async () => SIGNED_IN);
		const verifySessionPasskey = vi.fn(async () => {
			throw new Error("that passkey was not right");
		});
		const raw = fakeBridge({
			addPerson,
			verifySession,
			verifySessionPasskey,
			passkeysAvailable: async () => true,
		});
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		await screen.findByTestId("step-up-dialog");
		await user.click(await screen.findByTestId("step-up-passkey"));
		expect(await screen.findByTestId("step-up-error")).toHaveTextContent(
			"that passkey was not right",
		);
		expect(addPerson).toHaveBeenCalledTimes(1);
		await user.type(screen.getByTestId("step-up-password"), "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		await expect(pending).resolves.toEqual({ people: [] });
		expect(verifySession).toHaveBeenCalledWith("right password");
		expect(addPerson).toHaveBeenCalledTimes(2);
	});

	it("hides the passkey option when the host reports it unavailable", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError())
			.mockResolvedValueOnce({ people: [] });
		const verifySessionPasskey = vi.fn(async () => SIGNED_IN);
		const raw = fakeBridge({
			addPerson,
			verifySessionPasskey,
			passkeysAvailable: async () => false,
		});
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const user = userEvent.setup();
		const pending = bridge.addPerson({ email: "ana@example.com" });
		await screen.findByTestId("step-up-dialog");
		expect(screen.queryByTestId("step-up-passkey")).not.toBeInTheDocument();
		expect(screen.getByTestId("step-up-password")).toBeInTheDocument();
		await user.type(screen.getByTestId("step-up-password"), "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		await expect(pending).resolves.toEqual({ people: [] });
		expect(verifySessionPasskey).not.toHaveBeenCalled();
	});

	it("uses the compact sheet and touch targets when the host is compact and coarse", async () => {
		const addPerson = vi
			.fn<(...args: unknown[]) => Promise<unknown>>()
			.mockRejectedValueOnce(stepUpError());
		const raw = fakeBridge({
			addPerson,
			layoutMode: () => "compact",
			inputCapabilities: async () => ({ touch: true, hover: false, pointer: "coarse" }),
			verifySessionPasskey: async () => SIGNED_IN,
			passkeysAvailable: async () => true,
		});
		const { bridge, StepUpDialog } = await fresh(raw);
		render(<StepUpDialog />);
		const pending = bridge.addPerson({ email: "ana@example.com" });
		const settled = pending.catch((error: unknown) => error);
		const dialog = await screen.findByTestId("step-up-dialog");
		expect(dialog).toHaveClass("pdlg-sheet");
		expect(dialog).toHaveClass("stepup-touch");
		expect(await screen.findByTestId("step-up-passkey")).toHaveClass("stepup-passkey");
		fireEvent.keyDown(screen.getByTestId("step-up-password"), { key: "Escape" });
		expect(await settled).toBeInstanceOf(Error);
		expect(((await settled) as Error).message).toBe("that action was cancelled");
	});
});
