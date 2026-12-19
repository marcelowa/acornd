import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";

beforeEach(() => {
	window.history.replaceState({}, "", "/?preview=1");
});

afterEach(() => {
	window.history.replaceState({}, "", "/");
});

describe("the console window", () => {
	it("loads the recorded transcript and sends a typed message", async () => {
		const user = userEvent.setup();
		render(<App />);
		await screen.findByText(/Two clients on one workspace/);
		expect(screen.getByTestId("composer-input")).toHaveAttribute("dir", "auto");

		await user.type(screen.getByTestId("composer-input"), "also add a test for an empty queue");
		await user.click(screen.getByTestId("send"));

		expect(screen.getByText("also add a test for an empty queue")).toBeInTheDocument();
		expect(screen.getByTestId("composer-input")).toHaveValue("");
		expect(screen.getByTestId("composer-input")).toHaveAttribute("rows", "3");
	});

	it("pins model, effort and agent from the two popovers", async () => {
		const user = userEvent.setup();
		render(<App />);
		await screen.findByText(/Two clients on one workspace/);

		await user.click(screen.getByTestId("model-chip"));
		expect(screen.getByTestId("model-popover")).toBeInTheDocument();
		await user.click(screen.getByTestId("model-option-opus-4.5"));
		expect(screen.getByTestId("model-chip")).toHaveTextContent("opus-4.5");

		await user.click(screen.getByTestId("effort-high"));
		expect(screen.getByTestId("effort-chip")).toHaveTextContent("high");

		await user.type(screen.getByTestId("model-filter"), "zzz");
		expect(screen.getByText("No matches")).toBeInTheDocument();
		await user.click(screen.getByTestId("reset-defaults"));
		expect(screen.getByTestId("model-chip")).toHaveTextContent("sonnet-4.5");
		expect(screen.getByTestId("effort-chip")).toHaveTextContent("medium");

		await user.click(screen.getByTestId("agent-chip"));
		await user.click(screen.getByTestId("agent-option-reviewer"));
		expect(screen.getByTestId("agent-chip")).toHaveTextContent("reviewer");
	});

	it("opens the command palette with cmd+k and jumps to a session", async () => {
		render(<App />);
		await screen.findByText(/Two clients on one workspace/);

		fireEvent.keyDown(window, { key: "k", metaKey: true });
		expect(screen.getByTestId("palette")).toBeInTheDocument();

		fireEvent.change(screen.getByTestId("palette-input"), { target: { value: "vault" } });
		expect(screen.queryByTestId("palette-item-session-1")).not.toBeInTheDocument();
		fireEvent.keyDown(screen.getByTestId("palette-input"), { key: "Enter" });

		expect(screen.queryByTestId("palette")).not.toBeInTheDocument();
		const header = screen.getByText("Vault rotation notes", { selector: ".ct" });
		expect(header).toBeInTheDocument();

		fireEvent.keyDown(window, { key: "k", metaKey: true });
		fireEvent.change(screen.getByTestId("palette-input"), { target: { value: "zzz" } });
		expect(screen.getByText("No matches")).toBeInTheDocument();
	});

	it("toggles the inspector and the theme", async () => {
		const user = userEvent.setup();
		render(<App />);
		await screen.findByText(/Two clients on one workspace/);

		expect(screen.queryByTestId("inspector")).not.toBeInTheDocument();
		await user.click(screen.getByTestId("inspector-toggle"));
		expect(screen.getByTestId("inspector")).toBeInTheDocument();
		await user.click(screen.getByTestId("inspector-toggle"));
		expect(screen.queryByTestId("inspector")).not.toBeInTheDocument();
		fireEvent.keyDown(window, { key: "i", metaKey: true });
		expect(screen.getByTestId("inspector")).toBeInTheDocument();

		fireEvent.keyDown(window, { key: "Escape" });
		const before = document.documentElement.dataset.theme;
		await user.click(screen.getByTestId("theme-toggle"));
		await waitFor(() =>
			expect(document.documentElement.dataset.theme).toBe(
				before === "dark" ? "light" : "dark",
			),
		);
	});
});
