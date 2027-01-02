import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";

function openView(search: string) {
	window.history.replaceState({}, "", `/${search}`);
	return render(<App />);
}

afterEach(() => {
	window.history.replaceState({}, "", "/");
});

describe("secondary windows", () => {
	it("opens settings panes and edits local state", async () => {
		const user = userEvent.setup();
		openView("?preview=1&view=settings");
		expect(screen.getByTestId("settings")).toBeInTheDocument();
		expect(screen.getByText("Install defaults")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /Models & providers/ }));
		expect(screen.getByText("All providers")).toBeInTheDocument();
		await user.click(screen.getByLabelText("Allow opus-4.5"));
		expect(screen.getByText("5 models · 3 allowed")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /People/ }));
		await user.click(await screen.findByTestId("person-row-sofia@example.com"));
		await user.click(screen.getByTestId("person-revoke-sofia@example.com"));
		await user.click(await screen.findByTestId("person-row-sofia@example.com"));
		expect(screen.getByTestId("person-restore-sofia@example.com")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: /Updates/ }));
		expect(screen.getByText("v0.14.4")).toBeInTheDocument();
	});

	it("creates and forgets a workspace", async () => {
		const user = userEvent.setup();
		openView("?preview=1&view=workspaces");
		expect(screen.getByTestId("workspaces")).toBeInTheDocument();

		await user.type(screen.getByLabelText("New workspace name"), "docs");
		await user.click(screen.getByTestId("create-workspace"));
		expect(screen.getByText("docs", { selector: ".ttl" })).toBeInTheDocument();

		await user.click(screen.getByTestId("forget-workspace"));
		expect(screen.queryByText("docs", { selector: ".ttl" })).not.toBeInTheDocument();
	});

	it("filters runs and shows empty state", async () => {
		const user = userEvent.setup();
		openView("?preview=1&view=runs");
		expect(screen.getByText("Sandbox wake hang")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Failed 1" }));
		expect(screen.getByText("Sandbox wake hang")).toBeInTheDocument();
		expect(screen.queryByText("Refactor the SSE hub")).not.toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "All" }));
		await user.type(screen.getByLabelText("Filter runs"), "zzz");
		expect(screen.getByText("No runs")).toBeInTheDocument();
	});

	it("switches gateways from the status bar and shows connecting then offline", async () => {
		const user = userEvent.setup();
		openView("?preview=1");
		await screen.findByText(/Two clients on one workspace/);

		expect(screen.getByTestId("gateway-switcher")).toHaveTextContent("coding");
		await user.click(screen.getByTestId("gateway-switcher"));
		expect(screen.getByTestId("gateway-popover")).toBeInTheDocument();
		expect(screen.getByTestId("gateway-option-coding")).toHaveTextContent("✓");
		expect(screen.getByTestId("gateway-option-studio")).toHaveTextContent("offline");

		await user.click(screen.getByTestId("gateway-option-home"));
		expect(screen.queryByTestId("gateway-popover")).not.toBeInTheDocument();
		expect(await screen.findByText("Connecting to home…")).toBeInTheDocument();
		await waitFor(
			() => expect(screen.getByTestId("gateway-switcher")).toHaveTextContent("connected"),
			{ timeout: 1500 },
		);
		expect(await screen.findByText(/Two clients on one workspace/)).toBeInTheDocument();

		await user.click(screen.getByTestId("gateway-switcher"));
		await user.click(screen.getByTestId("gateway-option-studio"));
		await waitFor(
			() => expect(screen.getByTestId("gateway-switcher")).toHaveTextContent("offline"),
			{ timeout: 1500 },
		);
		expect(
			screen.getByText(/No answer from http:\/\/100\.83\.134\.125:7777/),
		).toBeInTheDocument();
	});

	it("opens the gateways window, adds a gateway and reports connect errors", async () => {
		const user = userEvent.setup();
		openView("?preview=1&view=gateways");
		expect(screen.getByTestId("gateways")).toBeInTheDocument();
		expect(screen.getByTestId("gateway-row-coding")).toHaveTextContent("active");
		expect(screen.getByText("Gateways", { selector: ".title" })).toBeInTheDocument();

		await user.click(screen.getByTestId("connect-gateway"));
		expect(screen.getByTestId("gateway-connect-email")).toBeInTheDocument();
		await user.click(screen.getByTestId("gateway-connect-method-token"));
		await user.type(screen.getByLabelText("Gateway name"), "lab");
		await user.type(screen.getByLabelText("Gateway address"), "http://192.168.50.20:7777");
		await user.type(screen.getByLabelText("Token or setup code"), "wrong");
		await user.click(screen.getByTestId("gateway-connect-submit"));
		expect(await screen.findByTestId("gateway-connect-error")).toHaveTextContent(
			"that is not this install's token",
		);

		await user.clear(screen.getByLabelText("Gateway address"));
		await user.type(
			screen.getByLabelText("Gateway address"),
			"http://unreachable.example:7777",
		);
		await user.click(screen.getByTestId("gateway-connect-submit"));
		await waitFor(() =>
			expect(screen.getByTestId("gateway-connect-error")).toHaveTextContent(
				"No answer from this address",
			),
		);

		await user.clear(screen.getByLabelText("Gateway address"));
		await user.type(screen.getByLabelText("Gateway address"), "http://192.168.50.20:7777");
		await user.clear(screen.getByLabelText("Token or setup code"));
		await user.type(screen.getByLabelText("Token or setup code"), "good-token");
		await user.click(screen.getByTestId("gateway-connect-submit"));
		await waitFor(() => expect(screen.getByTestId("gateway-row-lab")).toBeInTheDocument(), {
			timeout: 1500,
		});
		expect(screen.getByTestId("gateway-row-lab")).toHaveTextContent("active");
	});

	it("switches and forgets a saved gateway in the gateways window", async () => {
		const user = userEvent.setup();
		openView("?preview=1&view=gateways");
		await user.click(screen.getByTestId("gateway-row-home"));
		await user.click(screen.getByTestId("gateway-switch"));
		await waitFor(
			() => expect(screen.getByTestId("gateway-row-home")).toHaveTextContent("active"),
			{ timeout: 1500 },
		);
		expect(await screen.findByText("marcelo@waisman.dev")).toBeInTheDocument();

		await user.click(screen.getByTestId("gateway-row-coding"));
		await user.click(screen.getByTestId("gateway-forget"));
		expect(screen.queryByTestId("gateway-row-coding")).not.toBeInTheDocument();
		expect(screen.getByTestId("gateways")).toBeInTheDocument();
	});

	it("names the active gateway in secondary window titles", () => {
		openView("?preview=1&view=settings");
		expect(screen.getByText("Settings — coding")).toBeInTheDocument();
	});

	it("toggles the keyboard shortcuts sheet with cmd+/", () => {
		openView("?preview=1");
		expect(screen.queryByTestId("shortcuts-sheet")).not.toBeInTheDocument();
		fireEvent.keyDown(window, { key: "/", metaKey: true });
		expect(screen.getByTestId("shortcuts-sheet")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "/", metaKey: true });
		expect(screen.queryByTestId("shortcuts-sheet")).not.toBeInTheDocument();
	});
});
