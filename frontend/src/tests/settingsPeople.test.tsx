import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeError } from "../bridgeContract";

async function freshPeople(preview = true) {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const { createPreviewBridge } = await import("../bridgePreview");
	const bridge = createPreviewBridge({
		capabilities: { host: preview ? "web" : "desktop" },
		layout: "wide",
	});
	window.__ACORND_TEST_BRIDGE__ = bridge;
	const [{ SettingsCacheProvider }, { RealPeoplePane }, { StepUpDialog }] = await Promise.all([
		import("../settings/settingsCache"),
		import("../settings/RealPeoplePane"),
		import("../components/StepUpDialog"),
	]);
	return { bridge, SettingsCacheProvider, RealPeoplePane, StepUpDialog };
}

beforeEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

afterEach(() => {
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("People pane links and sessions", () => {
	it("shows a one-time invite link with separate copy buttons", async () => {
		const copied: string[] = [];
		const { bridge, SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const guest = await screen.findByTestId("person-row-guest@example.com");
		expect(guest.textContent ?? "").not.toContain("hash");

		const user = userEvent.setup();
		vi.stubGlobal("navigator", {
			clipboard: {
				writeText: vi.fn(async (text: string) => {
					copied.push(text);
				}),
			},
		});
		await user.click(screen.getByTestId("person-row-guest@example.com"));
		await user.click(screen.getByTestId("person-invite-guest@example.com"));
		const dialog = await screen.findByTestId("person-link-dialog");
		expect(within(dialog).getByTestId("person-link-kind")).toHaveTextContent("Invite link");
		expect(within(dialog).getByTestId("person-link-url")).toHaveTextContent(
			"/invite#ABCDEFGH23456789",
		);
		expect(within(dialog).getByTestId("person-link-code")).toHaveTextContent(
			"ABCD-EFGH-2345-6789",
		);
		expect(within(dialog).getByTestId("person-link-expires")).toHaveTextContent("Expires ");
		await user.click(within(dialog).getByTestId("person-link-copy-url"));
		await user.click(within(dialog).getByTestId("person-link-copy-code"));
		await waitFor(() =>
			expect(copied).toEqual(["/invite#ABCDEFGH23456789", "ABCD-EFGH-2345-6789"]),
		);

		await user.click(within(dialog).getByTestId("person-link-done"));
		expect(screen.queryByTestId("person-link-dialog")).not.toBeInTheDocument();
		expect(screen.queryByText(/ABCDEFGH23456789/)).not.toBeInTheDocument();
		expect(screen.queryByText(/ABCD-EFGH-2345-6789/)).not.toBeInTheDocument();
		// The one-time token is gone from the cached book as well as the DOM.
		expect(await bridge.listPeople()).toMatchObject({
			people: expect.arrayContaining([
				expect.objectContaining({
					email: "guest@example.com",
					link: expect.objectContaining({ kind: "invite" }),
				}),
			]),
		});
	});

	it("shows the new link once after adding a person and dismisses it from the DOM", async () => {
		const { SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const user = userEvent.setup();
		await screen.findByTestId("person-row-guest@example.com");
		await user.click(screen.getByTestId("person-add"));
		await user.type(screen.getByTestId("person-email"), "ana@example.com");
		await user.type(screen.getByTestId("person-name"), "Ana");
		await user.click(screen.getByTestId("person-save"));
		const dialog = await screen.findByTestId("person-link-dialog");
		expect(within(dialog).getByTestId("person-link-url")).toHaveTextContent(/\/invite#/);
		await user.click(within(dialog).getByTestId("person-link-close"));
		expect(screen.queryByTestId("person-link-dialog")).not.toBeInTheDocument();
		expect(await screen.findByTestId("person-row-ana@example.com")).toHaveTextContent(
			"invited",
		);
		expect(screen.queryByText(/ABCDEFGH23456789/)).not.toBeInTheDocument();
	});

	it("creates a reset link for an active person and confirms ending their sessions", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		const sessions = vi.spyOn(bridge, "revokePersonSessions");
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const user = userEvent.setup();
		await screen.findByTestId("person-row-sofia@example.com");
		await user.click(screen.getByTestId("person-row-sofia@example.com"));
		await user.click(screen.getByTestId("person-reset-sofia@example.com"));
		const dialog = await screen.findByTestId("person-link-dialog");
		expect(within(dialog).getByTestId("person-link-kind")).toHaveTextContent("Reset link");
		expect(within(dialog).getByTestId("person-link-url")).toHaveTextContent(/\/reset#/);
		await user.click(within(dialog).getByTestId("person-link-done"));

		await user.click(screen.getByTestId("person-row-sofia@example.com"));
		await user.click(screen.getByTestId("person-sessions-sofia@example.com"));
		expect(await screen.findByTestId("person-sessions-dialog")).toHaveTextContent(
			"sofia@example.com",
		);
		expect(sessions).not.toHaveBeenCalled();
		await user.click(screen.getByTestId("person-sessions-confirm-sofia@example.com"));
		await waitFor(() => expect(sessions).toHaveBeenCalledWith("sofia@example.com"));
		await waitFor(() =>
			expect(screen.queryByTestId("person-sessions-dialog")).not.toBeInTheDocument(),
		);
	});

	it("shows a refusal and keeps the row when a link or session action fails", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		vi.spyOn(bridge, "createResetLink").mockRejectedValueOnce(
			new Error("gateway: no reset link for this person"),
		);
		const sessions = vi
			.spyOn(bridge, "revokePersonSessions")
			.mockRejectedValueOnce(new Error("gateway: sessions could not be ended"));
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const user = userEvent.setup();
		await screen.findByTestId("person-row-sofia@example.com");
		await user.click(screen.getByTestId("person-row-sofia@example.com"));
		await user.click(screen.getByTestId("person-reset-sofia@example.com"));
		expect(await screen.findByTestId("people-action-error")).toHaveTextContent(
			"gateway: no reset link for this person",
		);
		expect(screen.queryByTestId("person-link-dialog")).not.toBeInTheDocument();

		await user.click(screen.getByTestId("person-row-sofia@example.com"));
		await user.click(screen.getByTestId("person-sessions-sofia@example.com"));
		await screen.findByTestId("person-sessions-dialog");
		await user.click(screen.getByTestId("person-sessions-confirm-sofia@example.com"));
		expect(await screen.findByTestId("person-sessions-error")).toHaveTextContent(
			"gateway: sessions could not be ended",
		);
		expect(sessions).toHaveBeenCalledWith("sofia@example.com");
	});

	it("opens the step-up prompt on a sensitive People action and retries it after verification", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane, StepUpDialog } = await freshPeople();
		const addPerson = vi.spyOn(bridge, "addPerson");
		addPerson.mockRejectedValueOnce(
			new BridgeError(
				"confirm your password to continue: this action needs a recent sign-in",
				{ status: 403, code: "step_up_required" },
			),
		);
		const verifySession = vi.spyOn(bridge, "verifySession");
		render(
			<>
				<SettingsCacheProvider>
					<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
				</SettingsCacheProvider>
				<StepUpDialog />
			</>,
		);
		const user = userEvent.setup();
		await screen.findByTestId("person-row-guest@example.com");
		await user.click(screen.getByTestId("person-add"));
		await user.type(screen.getByTestId("person-email"), "ana@example.com");
		await user.type(screen.getByTestId("person-name"), "Ana");
		await user.click(screen.getByTestId("person-save"));
		expect(await screen.findByTestId("step-up-dialog")).toBeInTheDocument();
		await user.type(screen.getByTestId("step-up-password"), "right password");
		await user.click(screen.getByTestId("step-up-submit"));
		const linkDialog = await screen.findByTestId("person-link-dialog");
		expect(within(linkDialog).getByTestId("person-link-url")).toHaveTextContent(/\/invite#/);
		expect(addPerson).toHaveBeenCalledTimes(2);
		expect(verifySession).toHaveBeenCalledWith("right password");
		expect(await screen.findByTestId("person-row-ana@example.com")).toBeInTheDocument();
	});

	it("cancelling the step-up prompt leaves the People action unperformed", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane, StepUpDialog } = await freshPeople();
		const addPerson = vi.spyOn(bridge, "addPerson");
		addPerson.mockRejectedValueOnce(
			new BridgeError(
				"confirm your password to continue: this action needs a recent sign-in",
				{ status: 403, code: "step_up_required" },
			),
		);
		render(
			<>
				<SettingsCacheProvider>
					<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
				</SettingsCacheProvider>
				<StepUpDialog />
			</>,
		);
		const user = userEvent.setup();
		await screen.findByTestId("person-row-guest@example.com");
		await user.click(screen.getByTestId("person-add"));
		await user.type(screen.getByTestId("person-email"), "ana@example.com");
		await user.click(screen.getByTestId("person-save"));
		expect(await screen.findByTestId("step-up-dialog")).toBeInTheDocument();
		await user.click(screen.getByTestId("step-up-cancel"));
		await waitFor(() => expect(screen.queryByTestId("step-up-dialog")).not.toBeInTheDocument());
		expect(screen.queryByTestId("person-link-dialog")).not.toBeInTheDocument();
		expect(screen.queryByTestId("person-row-ana@example.com")).not.toBeInTheDocument();
		expect(addPerson).toHaveBeenCalledTimes(1);
		expect(await screen.findByTestId("people-action-error")).toHaveTextContent(
			"that action was cancelled",
		);
	});

	it("renders in a compact pane with the same visible actions", async () => {
		const { SettingsCacheProvider, RealPeoplePane } = await freshPeople(false);
		render(
			<div className="compact">
				<div className="compact-pane">
					<SettingsCacheProvider>
						<RealPeoplePane
							gatewayId="coding"
							workspace="personal"
							onCount={() => {}}
						/>
					</SettingsCacheProvider>
				</div>
			</div>,
		);
		const user = userEvent.setup();
		await user.click(await screen.findByTestId("person-row-sofia@example.com"));
		expect(screen.getByTestId("person-reset-sofia@example.com")).toBeVisible();
		expect(screen.getByTestId("person-sessions-sofia@example.com")).toBeVisible();
		expect(screen.getByTestId("person-revoke-sofia@example.com")).toBeVisible();
	});

	it("shows a person's details with times, and a date alone without a time", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		const { people } = await bridge.listPeople();
		vi.spyOn(bridge, "listPeople").mockResolvedValue({
			people: people.map((person) =>
				person.email === "sofia@example.com"
					? {
							...person,
							created: "2026-04-21",
							last_seen: "2026-12-17T09:12:00",
						}
					: person,
			),
		});
		const canCreate = vi.spyOn(bridge, "setPersonCanCreate");
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const user = userEvent.setup();
		await user.click(await screen.findByTestId("person-row-sofia@example.com"));
		const detail = screen.getByTestId("person-detail");
		expect(detail).toHaveTextContent("Created" + "April 21, 2026");
		expect(detail).not.toHaveTextContent("April 21, 2026,");
		expect(detail).toHaveTextContent("December 17, 2026, 09:12");
		await user.click(within(detail).getByRole("button", { name: "Create workspaces" }));
		expect(canCreate).toHaveBeenCalledWith("sofia@example.com", expect.any(Boolean));
	});

	it("shows in the details that a person has no credential, and their open link", async () => {
		const { bridge, SettingsCacheProvider, RealPeoplePane } = await freshPeople();
		const { people } = await bridge.listPeople();
		vi.spyOn(bridge, "listPeople").mockResolvedValue({
			people: people.map((person) =>
				person.email === "guest@example.com"
					? {
							...person,
							has_password: false,
							passkeys: [],
							link: { kind: "invite", expires: "2026-04-21T14:00:00" },
						}
					: { ...person, has_password: true },
			),
		});
		render(
			<SettingsCacheProvider>
				<RealPeoplePane gatewayId="coding" workspace="personal" onCount={() => {}} />
			</SettingsCacheProvider>,
		);
		const user = userEvent.setup();
		await user.click(await screen.findByTestId("person-row-guest@example.com"));
		expect(screen.getByTestId("person-no-credential")).toHaveTextContent(
			"No credential — create a link",
		);
		expect(screen.getByTestId("person-link-state")).toHaveTextContent(
			"Invite link open · expires April 21, 2026, 14:00",
		);
		await user.click(screen.getByRole("button", { name: "Close" }));
		await user.click(screen.getByTestId("person-row-sofia@example.com"));
		expect(screen.queryByTestId("person-no-credential")).not.toBeInTheDocument();
		expect(screen.queryByTestId("person-link-state")).not.toBeInTheDocument();
	});
});
