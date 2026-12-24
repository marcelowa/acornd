import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function freshPanes() {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { createPreviewBridge } = await import("../bridgePreview");
	const bridge = createPreviewBridge({ layout: "wide" });
	window.__ACORND_TEST_BRIDGE__ = bridge;
	const [{ SettingsCacheProvider }, { RealAccountPane }, { RealDevicesPane }] = await Promise.all(
		[
			import("../settings/settingsCache"),
			import("../settings/RealAccountPane"),
			import("../settings/RealDevicesPane"),
		],
	);
	return { bridge, SettingsCacheProvider, RealAccountPane, RealDevicesPane };
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	vi.restoreAllMocks();
});

describe("Account pane", () => {
	it("validates the new password and confirm field, then changes the password and clears the form", async () => {
		const { bridge, RealAccountPane } = await freshPanes();
		const changePassword = vi.spyOn(bridge, "changePassword");
		render(<RealAccountPane />);
		expect(await screen.findByText(/Signed in as marcelo@waisman.dev/)).toBeInTheDocument();
		const user = userEvent.setup();
		const password = screen.getByTestId("account-new-password");
		const confirm = screen.getByTestId("account-confirm-password");

		await user.type(password, "short");
		await user.type(confirm, "short");
		await user.click(screen.getByTestId("account-save"));
		expect(await screen.findByTestId("account-error")).toHaveTextContent(
			"password must be at least 12 characters",
		);
		expect(changePassword).not.toHaveBeenCalled();

		await user.clear(password);
		await user.clear(confirm);
		await user.type(password, "a long enough password");
		await user.type(confirm, "a different long password");
		await user.click(screen.getByTestId("account-save"));
		expect(await screen.findByTestId("account-error")).toHaveTextContent(
			"the two passwords do not match",
		);
		expect(changePassword).not.toHaveBeenCalled();

		await user.clear(password);
		await user.clear(confirm);
		const chosen = "  a passphrase with spaces  ";
		await user.type(password, chosen);
		await user.type(confirm, chosen);
		await user.click(screen.getByTestId("account-save"));
		await waitFor(() => expect(changePassword).toHaveBeenCalledWith(chosen));
		expect(await screen.findByTestId("account-success")).toHaveTextContent("Password changed.");
		expect(password).toHaveValue("");
		expect(confirm).toHaveValue("");
		expect(screen.queryByTestId("account-error")).not.toBeInTheDocument();
	});

	it("shows the server refusal sentence and keeps the password fields", async () => {
		const { bridge, RealAccountPane } = await freshPanes();
		vi.spyOn(bridge, "changePassword").mockRejectedValueOnce(
			new Error("choose a password that is not in the common-password list"),
		);
		render(<RealAccountPane />);
		const user = userEvent.setup();
		await user.type(screen.getByTestId("account-new-password"), "password1234");
		await user.type(screen.getByTestId("account-confirm-password"), "password1234");
		await user.click(screen.getByTestId("account-save"));
		expect(await screen.findByTestId("account-error")).toHaveTextContent(
			"choose a password that is not in the common-password list",
		);
		expect(screen.getByTestId("account-new-password")).toHaveValue("password1234");
		expect(screen.queryByTestId("account-success")).not.toBeInTheDocument();
	});
});

describe("Devices pane", () => {
	it("lists client, label, last seen and the current marker, and revokes a device with confirmation", async () => {
		const { bridge, SettingsCacheProvider, RealDevicesPane } = await freshPanes();
		const revokeSession = vi.spyOn(bridge, "revokeSession");
		const changed = vi.fn();
		window.addEventListener("acornd:session-changed", changed);
		render(
			<SettingsCacheProvider>
				<RealDevicesPane gatewayId="coding" />
			</SettingsCacheProvider>,
		);
		const thisDevice = await screen.findByTestId("device-row-dev-desktop");
		expect(thisDevice).toHaveTextContent("This computer");
		expect(thisDevice).toHaveTextContent("desktop");
		expect(thisDevice).toHaveTextContent("current");
		expect(thisDevice).toHaveTextContent("2026-12-23T12:00:00Z");
		const other = screen.getByTestId("device-row-dev-phone");
		expect(other).toHaveTextContent("Phone");
		expect(other).toHaveTextContent("mobile");
		expect(other).not.toHaveTextContent("current");
		expect(screen.getByTestId("devices-table").textContent ?? "").not.toContain("hash");

		const user = userEvent.setup();
		await user.click(within(other).getByTestId("device-sign-out-dev-phone"));
		const dialog = await screen.findByTestId("device-confirm-dialog");
		expect(dialog).toHaveTextContent("Sign out Phone?");
		await user.click(screen.getByTestId("device-confirm-cancel"));
		expect(screen.queryByTestId("device-confirm-dialog")).not.toBeInTheDocument();
		expect(revokeSession).not.toHaveBeenCalled();

		await user.click(within(other).getByTestId("device-sign-out-dev-phone"));
		await screen.findByTestId("device-confirm-dialog");
		await user.click(screen.getByTestId("device-confirm-submit"));
		await waitFor(() => expect(revokeSession).toHaveBeenCalledWith("dev-phone"));
		await waitFor(() =>
			expect(screen.queryByTestId("device-row-dev-phone")).not.toBeInTheDocument(),
		);
		expect(screen.getByTestId("device-row-dev-desktop")).toBeInTheDocument();
		expect(changed).not.toHaveBeenCalled();
		window.removeEventListener("acornd:session-changed", changed);
	});

	it("signs out the current device and notifies that the session ended", async () => {
		const { bridge, SettingsCacheProvider, RealDevicesPane } = await freshPanes();
		const revokeSession = vi.spyOn(bridge, "revokeSession");
		const changed = vi.fn();
		window.addEventListener("acornd:session-changed", changed);
		render(
			<SettingsCacheProvider>
				<RealDevicesPane gatewayId="coding" />
			</SettingsCacheProvider>,
		);
		await screen.findByTestId("device-row-dev-desktop");
		const user = userEvent.setup();
		await user.click(screen.getByTestId("device-sign-out-dev-desktop"));
		await screen.findByTestId("device-confirm-dialog");
		await user.click(screen.getByTestId("device-confirm-submit"));
		await waitFor(() => expect(revokeSession).toHaveBeenCalledWith("dev-desktop"));
		await waitFor(() =>
			expect(screen.queryByTestId("device-row-dev-desktop")).not.toBeInTheDocument(),
		);
		expect(screen.getByTestId("device-row-dev-phone")).toBeInTheDocument();
		expect(changed).toHaveBeenCalledTimes(1);
		expect(await bridge.probeGateway("https://coding.example.ts.net")).toMatchObject({
			signedIn: false,
		});
		window.removeEventListener("acornd:session-changed", changed);
	});

	it("signs out all devices with confirmation and shows the empty list", async () => {
		const { bridge, SettingsCacheProvider, RealDevicesPane } = await freshPanes();
		const signOutAll = vi.spyOn(bridge, "signOutAll");
		const changed = vi.fn();
		window.addEventListener("acornd:session-changed", changed);
		render(
			<SettingsCacheProvider>
				<RealDevicesPane gatewayId="coding" />
			</SettingsCacheProvider>,
		);
		await screen.findByTestId("device-row-dev-desktop");
		const user = userEvent.setup();
		await user.click(screen.getByTestId("devices-sign-out-all"));
		const dialog = await screen.findByTestId("device-confirm-dialog");
		expect(dialog).toHaveTextContent("This browser will be signed out too.");
		await user.click(screen.getByTestId("device-confirm-submit"));
		await waitFor(() => expect(signOutAll).toHaveBeenCalledTimes(1));
		expect(await screen.findByTestId("devices-empty")).toBeInTheDocument();
		expect(changed).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("device-row-dev-desktop")).not.toBeInTheDocument();
		window.removeEventListener("acornd:session-changed", changed);
	});

	it("shows a refusal and keeps the device list when a revoke fails", async () => {
		const { bridge, SettingsCacheProvider, RealDevicesPane } = await freshPanes();
		vi.spyOn(bridge, "revokeSession").mockRejectedValueOnce(
			new Error("gateway: that session could not be ended"),
		);
		render(
			<SettingsCacheProvider>
				<RealDevicesPane gatewayId="coding" />
			</SettingsCacheProvider>,
		);
		await screen.findByTestId("device-row-dev-phone");
		const user = userEvent.setup();
		await user.click(screen.getByTestId("device-sign-out-dev-phone"));
		await screen.findByTestId("device-confirm-dialog");
		await user.click(screen.getByTestId("device-confirm-submit"));
		expect(await screen.findByTestId("device-confirm-error")).toHaveTextContent(
			"gateway: that session could not be ended",
		);
		expect(screen.getByTestId("device-row-dev-phone")).toBeInTheDocument();
	});
});
